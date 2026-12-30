import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, count, desc, eq, gt, isNull, or } from "drizzle-orm";
import type Redis from "ioredis";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { apiKeys, workspaces } from "@/db/schema";
import { logger } from "@/lib/logger";
import { getCacheRedis } from "@/lib/redis";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";
import { normalizeApiScopes, type ApiScope } from "./scopes";

const DAY_MS = 86_400_000;
const TOUCH_REDIS_PREFIX = "apikey:touch:";

export type ApiKeyStatus = "ACTIVE" | "EXPIRED" | "REVOKED";

export interface SerializedApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: ApiScope[];
  status: ApiKeyStatus;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export class ApiKeyServiceError extends Error {
  readonly code: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT";

  constructor(code: ApiKeyServiceError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export function hashApiKey(rawKey: string): string {
  const env = getEnv();
  return createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(rawKey.trim())
    .digest("hex");
}

export function verifyApiKeyHash(rawKey: string, storedHashHex: string): boolean {
  if (!rawKey || !storedHashHex || storedHashHex.length !== 64) {
    return false;
  }
  const computed = Buffer.from(hashApiKey(rawKey), "hex");
  const expected = Buffer.from(storedHashHex, "hex");
  if (computed.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(computed, expected);
}

export function mintRawApiKey(): {
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
} {
  const env = getEnv();
  const publicId = randomBytes(6).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const keyPrefix = `${env.API_KEY_PREFIX}_${publicId}`;
  const rawKey = `${keyPrefix}_${secret}`;
  const keyHash = hashApiKey(rawKey);
  return { rawKey, keyPrefix, keyHash };
}

export function computeApiKeyStatus(
  row: { revokedAt: Date | null; expiresAt: Date | null },
  now: Date = new Date()
): ApiKeyStatus {
  if (row.revokedAt) return "REVOKED";
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) return "EXPIRED";
  return "ACTIVE";
}

export function serializeApiKey(
  row: typeof apiKeys.$inferSelect,
  now: Date = new Date()
): SerializedApiKey {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.keyPrefix,
    scopes: normalizeApiScopes(row.scopes),
    status: computeApiKeyStatus(row, now),
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listWorkspaceApiKeys(
  workspaceId: string,
  options: { db?: Database; now?: Date } = {}
): Promise<SerializedApiKey[]> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const rows = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.workspaceId, workspaceId))
    .orderBy(desc(apiKeys.createdAt));

  return rows.map((row) => serializeApiKey(row, now));
}

export async function createWorkspaceApiKey(input: {
  workspaceId: string;
  userId: string;
  name: string;
  scopes: readonly string[];
  expiresInDays?: number | null;
  db?: Database;
  now?: Date;
}): Promise<{ apiKey: SerializedApiKey; rawKey: string }> {
  const env = getEnv();
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();

  const cleanName = input.name.trim();
  if (cleanName.length < 1 || cleanName.length > 80) {
    throw new ApiKeyServiceError(
      "BAD_REQUEST",
      "API key name must be between 1 and 80 characters."
    );
  }

  const normalizedScopes = normalizeApiScopes(input.scopes);
  if (normalizedScopes.length === 0) {
    throw new ApiKeyServiceError("BAD_REQUEST", "Select at least one valid API scope.");
  }

  let expiresAt: Date | null = null;
  if (input.expiresInDays !== undefined && input.expiresInDays !== null) {
    if (
      !Number.isInteger(input.expiresInDays) ||
      input.expiresInDays < env.API_KEY_MIN_EXPIRY_DAYS ||
      input.expiresInDays > env.API_KEY_MAX_EXPIRY_DAYS
    ) {
      throw new ApiKeyServiceError(
        "BAD_REQUEST",
        `Expiration must be between ${env.API_KEY_MIN_EXPIRY_DAYS} and ${env.API_KEY_MAX_EXPIRY_DAYS} days.`
      );
    }
    expiresAt = new Date(now.getTime() + input.expiresInDays * DAY_MS);
  }

  const minted = mintRawApiKey();

  const created = await db.transaction(async (tx) => {
    const [lockedWorkspace] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, input.workspaceId))
      .for("update");

    if (!lockedWorkspace) {
      throw new ApiKeyServiceError("NOT_FOUND", "Workspace not found.");
    }

    if (lockedWorkspace.plan !== "PRO") {
      throw new ApiKeyServiceError(
        "FORBIDDEN",
        "Public REST API keys require the Pro plan."
      );
    }

    if (!isWorkspaceFullAccess(lockedWorkspace, now)) {
      throw new ApiKeyServiceError(
        "FORBIDDEN",
        "Your workspace is in Lite mode. Reactivate your Pro plan to create API keys."
      );
    }

    const [activeCount] = await tx
      .select({ total: count() })
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.workspaceId, input.workspaceId),
          isNull(apiKeys.revokedAt),
          or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now))
        )
      );

    if (Number(activeCount?.total ?? 0) >= env.MAX_API_KEYS_PER_WORKSPACE) {
      throw new ApiKeyServiceError(
        "FORBIDDEN",
        `Workspaces support up to ${env.MAX_API_KEYS_PER_WORKSPACE} active API keys. Revoke an unused key first.`
      );
    }

    const [inserted] = await tx
      .insert(apiKeys)
      .values({
        workspaceId: input.workspaceId,
        createdByUserId: input.userId,
        name: cleanName,
        keyPrefix: minted.keyPrefix,
        keyHash: minted.keyHash,
        scopes: normalizedScopes,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return inserted;
  });

  return {
    apiKey: serializeApiKey(created, now),
    rawKey: minted.rawKey,
  };
}

export async function rotateWorkspaceApiKey(input: {
  workspaceId: string;
  userId: string;
  keyId: string;
  db?: Database;
  now?: Date;
}): Promise<{ apiKey: SerializedApiKey; rawKey: string; revokedKeyId: string }> {
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();
  const minted = mintRawApiKey();

  const created = await db.transaction(async (tx) => {
    const [lockedWorkspace] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, input.workspaceId))
      .for("update");

    if (!lockedWorkspace) {
      throw new ApiKeyServiceError("NOT_FOUND", "Workspace not found.");
    }

    if (lockedWorkspace.plan !== "PRO") {
      throw new ApiKeyServiceError(
        "FORBIDDEN",
        "Public REST API keys require the Pro plan."
      );
    }

    if (!isWorkspaceFullAccess(lockedWorkspace, now)) {
      throw new ApiKeyServiceError(
        "FORBIDDEN",
        "Your workspace is in Lite mode. Reactivate your Pro plan to rotate API keys."
      );
    }

    const [existing] = await tx
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.id, input.keyId), eq(apiKeys.workspaceId, input.workspaceId)))
      .for("update");

    if (!existing) {
      throw new ApiKeyServiceError("NOT_FOUND", "API key not found.");
    }

    if (existing.revokedAt) {
      throw new ApiKeyServiceError(
        "BAD_REQUEST",
        "Revoked API keys cannot be rotated. Create a new key instead."
      );
    }

    // Preserve the original validity window duration if the key had an expiry date
    let nextExpiresAt: Date | null = null;
    if (existing.expiresAt) {
      const originalDurationMs = Math.max(
        DAY_MS,
        existing.expiresAt.getTime() - existing.createdAt.getTime()
      );
      nextExpiresAt = new Date(now.getTime() + originalDurationMs);
    }

    await tx
      .update(apiKeys)
      .set({
        revokedAt: now,
        updatedAt: now,
      })
      .where(eq(apiKeys.id, existing.id));

    const [inserted] = await tx
      .insert(apiKeys)
      .values({
        workspaceId: input.workspaceId,
        createdByUserId: input.userId,
        name: existing.name,
        keyPrefix: minted.keyPrefix,
        keyHash: minted.keyHash,
        scopes: normalizeApiScopes(existing.scopes),
        expiresAt: nextExpiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return inserted;
  });

  return {
    apiKey: serializeApiKey(created, now),
    rawKey: minted.rawKey,
    revokedKeyId: input.keyId,
  };
}

export async function revokeWorkspaceApiKey(input: {
  workspaceId: string;
  keyId: string;
  db?: Database;
  now?: Date;
}): Promise<SerializedApiKey> {
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();

  const [existing] = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.id, input.keyId), eq(apiKeys.workspaceId, input.workspaceId)))
    .limit(1);

  if (!existing) {
    throw new ApiKeyServiceError("NOT_FOUND", "API key not found.");
  }

  if (existing.revokedAt) {
    return serializeApiKey(existing, now);
  }

  const [updated] = await db
    .update(apiKeys)
    .set({
      revokedAt: now,
      updatedAt: now,
    })
    .where(eq(apiKeys.id, existing.id))
    .returning();

  return serializeApiKey(updated, now);
}

/**
 * Debounces `api_keys.last_used_at` updates via `redis-cache` so high-QPS read traffic
 * never causes write amplification on PostgreSQL.
 */
export async function touchApiKeyLastUsedDebounced(
  keyId: string,
  options: { db?: Database; now?: Date; cacheRedis?: Redis } = {}
): Promise<void> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const redis = options.cacheRedis ?? getCacheRedis();

  try {
    const acquired = await redis.set(
      `${TOUCH_REDIS_PREFIX}${keyId}`,
      "1",
      "EX",
      env.API_KEY_LAST_USED_DEBOUNCE_SECONDS,
      "NX"
    );
    if (acquired !== "OK") {
      return;
    }
  } catch (error) {
    logger.debug({ err: error, keyId }, "API key lastUsedAt debounce cache unavailable");
  }

  try {
    await db
      .update(apiKeys)
      .set({ lastUsedAt: now })
      .where(eq(apiKeys.id, keyId));
  } catch (error) {
    logger.warn({ err: error, keyId }, "Failed updating API key lastUsedAt timestamp");
  }
}
