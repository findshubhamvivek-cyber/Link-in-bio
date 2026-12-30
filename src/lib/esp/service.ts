import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, count, desc, eq, isNull, or, sql } from "drizzle-orm";
import { ZodError } from "zod";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import {
  blocks,
  espConnections,
  espDeliveryLogs,
  formSubmissions,
  profiles,
  users,
  workspaces,
} from "@/db/schema";
import { signStandardWebhookPayload } from "@/lib/billing/dodo";
import type { DnsLookupFn } from "@/lib/growth/importer";
import { logger } from "@/lib/logger";
import {
  decryptSecret,
  encryptSecret,
  isTokenEncryptionConfigured,
} from "@/lib/trust/encryption";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";
import { assertSafeWebhookUrl, executePinnedJsonRequest, type PinnedJsonResponse } from "./http";
import {
  getEspProviderMeta,
  isBeehiivConfig,
  isKitConfig,
  isMailchimpConfig,
  isWebhookConfig,
  parseProviderConfig,
  type EspConnectionConfig,
  type EspProviderId,
} from "./providers";

export type EspServiceErrorCode =
  | "BAD_REQUEST"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "PRECONDITION_FAILED";

export class EspServiceError extends Error {
  readonly code: EspServiceErrorCode;
  constructor(code: EspServiceErrorCode, message: string) {
    super(message);
    this.name = "EspServiceError";
    this.code = code;
  }
}

export class TransientEspDeliveryError extends Error {
  readonly failedConnections: number;
  constructor(message: string, failedConnections: number) {
    super(message);
    this.name = "TransientEspDeliveryError";
    this.failedConnections = failedConnections;
  }
}

export interface SerializedEspConnection {
  id: string;
  workspaceId: string;
  profileId: string | null;
  profileSlug: string | null;
  provider: EspProviderId;
  label: string;
  isEnabled: boolean;
  secretHint: string;
  config: EspConnectionConfig;
  syncFormSubmissions: boolean;
  syncLeadGates: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedEspDeliveryLog {
  id: string;
  connectionId: string;
  submissionId: string | null;
  status: "PENDING" | "DELIVERED" | "FAILED" | "SKIPPED";
  attempts: number;
  httpStatus: number | null;
  errorMessage: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EspLeadPayload {
  event: "lead.captured" | "lead.test";
  deliveryId: string;
  occurredAt: string;
  workspaceId: string;
  profile: {
    id: string;
    slug: string;
    displayName: string;
  };
  block: {
    id: string;
    title: string;
  };
  submission: {
    id: string | null;
    sourceType: "FORM" | "LEAD_GATE";
    email: string | null;
    answers: Record<string, string>;
    createdAt: string;
  };
}

export interface EspDeliveryRuntimeOptions {
  db?: Database;
  fetcher?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  now?: Date;
}

export function maskSecretHint(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) {
    return "••••";
  }
  return `••••${trimmed.slice(-4)}`;
}

export function generateWebhookSigningSecret(): string {
  return `whsec_${randomBytes(32).toString("base64")}`;
}

export function isTransientHttpStatus(status: number | null): boolean {
  if (status === null || status === 0) return true;
  return status === 408 || status === 429 || status >= 500;
}

function serializeEspConnection(
  row: typeof espConnections.$inferSelect,
  profileSlug: string | null = null
): SerializedEspConnection {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    profileId: row.profileId,
    profileSlug,
    provider: row.provider,
    label: row.label,
    isEnabled: row.isEnabled,
    secretHint: row.secretHint,
    config: row.config,
    syncFormSubmissions: row.syncFormSubmissions,
    syncLeadGates: row.syncLeadGates,
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    lastError: row.lastError,
    consecutiveFailures: row.consecutiveFailures,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function serializeEspDeliveryLog(
  row: typeof espDeliveryLogs.$inferSelect
): SerializedEspDeliveryLog {
  return {
    id: row.id,
    connectionId: row.connectionId,
    submissionId: row.submissionId,
    status: row.status,
    attempts: row.attempts,
    httpStatus: row.httpStatus,
    errorMessage: row.errorMessage,
    deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function normalizeAnswersMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string") {
      result[key] = value;
    } else if (typeof value === "number" || typeof value === "boolean") {
      result[key] = String(value);
    }
  }
  return result;
}

function extractNameParts(answers: Record<string, string>): {
  firstName?: string;
  lastName?: string;
} {
  let firstName: string | undefined;
  let lastName: string | undefined;
  let fullName: string | undefined;

  for (const [rawKey, rawVal] of Object.entries(answers)) {
    const value = rawVal.trim();
    if (!value) continue;
    const key = rawKey.trim().toLowerCase().replace(/[^a-z]/g, "");
    if (!firstName && (key === "firstname" || key === "fname")) {
      firstName = value;
    } else if (!lastName && (key === "lastname" || key === "lname")) {
      lastName = value;
    } else if (!fullName && (key === "name" || key === "fullname")) {
      fullName = value;
    }
  }

  if (!firstName && fullName) {
    const parts = fullName.split(/\s+/).filter(Boolean);
    firstName = parts[0];
    if (!lastName && parts.length > 1) {
      lastName = parts.slice(1).join(" ");
    }
  }

  return {
    ...(firstName ? { firstName: firstName.slice(0, 80) } : {}),
    ...(lastName ? { lastName: lastName.slice(0, 80) } : {}),
  };
}

function formatConfigValidationError(err: unknown): string {
  if (err instanceof ZodError) {
    const messages = err.issues.map((issue) => issue.message.trim()).filter(Boolean);
    if (messages.length > 0) {
      return Array.from(new Set(messages)).join(" ");
    }
  }
  return err instanceof Error ? err.message : "Invalid provider configuration.";
}

function formatProviderError(provider: EspProviderId, res: PinnedJsonResponse): string {
  const detail = res.bodySnippet ? `: ${res.bodySnippet}` : "";
  return `${provider} returned HTTP ${res.status}${detail}`.slice(0, 500);
}

export async function listWorkspaceEspConnections(
  workspaceId: string,
  options: { db?: Database } = {}
): Promise<SerializedEspConnection[]> {
  const db = options.db ?? getDb();
  const rows = await db
    .select({
      connection: espConnections,
      profileSlug: profiles.slug,
    })
    .from(espConnections)
    .leftJoin(profiles, eq(profiles.id, espConnections.profileId))
    .where(eq(espConnections.workspaceId, workspaceId))
    .orderBy(desc(espConnections.createdAt));

  return rows.map((row) => serializeEspConnection(row.connection, row.profileSlug ?? null));
}

export async function createEspConnection(
  input: {
    workspaceId: string;
    profileId?: string | null;
    provider: EspProviderId;
    label: string;
    secret?: string;
    config: unknown;
    syncFormSubmissions?: boolean;
    syncLeadGates?: boolean;
  },
  options: { db?: Database; dnsLookup?: DnsLookupFn; now?: Date } = {}
): Promise<{
  connection: SerializedEspConnection;
  generatedSigningSecret: string | null;
}> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  if (!isTokenEncryptionConfigured()) {
    throw new EspServiceError(
      "PRECONDITION_FAILED",
      "TOKEN_ENCRYPTION_KEY is not configured on this server. Configure a 32-byte encryption key before connecting ESP integrations."
    );
  }

  const label = input.label.trim();
  if (label.length < 1 || label.length > 80) {
    throw new EspServiceError("BAD_REQUEST", "Connection label must be between 1 and 80 characters.");
  }

  let validatedConfig: EspConnectionConfig;
  try {
    validatedConfig = parseProviderConfig(input.provider, input.config);
  } catch (err) {
    throw new EspServiceError("BAD_REQUEST", formatConfigValidationError(err));
  }

  if (isWebhookConfig(input.provider, validatedConfig)) {
    try {
      await assertSafeWebhookUrl(validatedConfig.targetUrl, options.dnsLookup);
    } catch (err) {
      throw new EspServiceError(
        "BAD_REQUEST",
        err instanceof Error ? err.message : "Webhook URL failed security validation."
      );
    }
  }

  const rawSecret = (input.secret ?? "").trim();
  let resolvedSecret = rawSecret;
  let generatedSigningSecret: string | null = null;

  if (input.provider === "WEBHOOK") {
    if (!resolvedSecret) {
      resolvedSecret = generateWebhookSigningSecret();
      generatedSigningSecret = resolvedSecret;
    } else if (resolvedSecret.length < 8 || resolvedSecret.length > 512) {
      throw new EspServiceError(
        "BAD_REQUEST",
        "Webhook signing secret must be between 8 and 512 characters."
      );
    }
  } else {
    if (resolvedSecret.length < 6 || resolvedSecret.length > 512) {
      throw new EspServiceError(
        "BAD_REQUEST",
        `${getEspProviderMeta(input.provider).secretLabel} is required (6-512 characters).`
      );
    }
  }

  const secretEnc = encryptSecret(resolvedSecret);
  const secretHint = maskSecretHint(resolvedSecret);

  const created = await db.transaction(async (tx) => {
    const [lockedWorkspace] = await tx
      .select({
        id: workspaces.id,
        subscriptionStatus: workspaces.subscriptionStatus,
        accessExpiresAt: workspaces.accessExpiresAt,
        graceEndsAt: workspaces.graceEndsAt,
      })
      .from(workspaces)
      .where(eq(workspaces.id, input.workspaceId))
      .for("update")
      .limit(1);

    if (!lockedWorkspace) {
      throw new EspServiceError("NOT_FOUND", "Workspace not found.");
    }

    if (lockedWorkspace.subscriptionStatus === "PROSPECT") {
      throw new EspServiceError(
        "FORBIDDEN",
        "Claim this workspace before configuring ESP integrations."
      );
    }

    if (!isWorkspaceFullAccess(lockedWorkspace, now)) {
      throw new EspServiceError(
        "FORBIDDEN",
        "ESP integrations are paused in Lite mode. Reactivate your subscription to add connections."
      );
    }

    const [countRow] = await tx
      .select({ total: count() })
      .from(espConnections)
      .where(eq(espConnections.workspaceId, input.workspaceId));

    if ((countRow?.total ?? 0) >= env.ESP_MAX_CONNECTIONS_PER_WORKSPACE) {
      throw new EspServiceError(
        "PRECONDITION_FAILED",
        `Maximum of ${env.ESP_MAX_CONNECTIONS_PER_WORKSPACE} ESP connections per workspace reached.`
      );
    }

    let profileSlug: string | null = null;
    const normalizedProfileId = input.profileId ?? null;
    if (normalizedProfileId) {
      const [profileRow] = await tx
        .select({ id: profiles.id, slug: profiles.slug })
        .from(profiles)
        .where(
          and(
            eq(profiles.id, normalizedProfileId),
            eq(profiles.workspaceId, input.workspaceId)
          )
        )
        .limit(1);
      if (!profileRow) {
        throw new EspServiceError("NOT_FOUND", "Selected profile not found in this workspace.");
      }
      profileSlug = profileRow.slug;
    }

    const [inserted] = await tx
      .insert(espConnections)
      .values({
        workspaceId: input.workspaceId,
        profileId: normalizedProfileId,
        provider: input.provider,
        label,
        isEnabled: true,
        secretEnc,
        secretHint,
        config: validatedConfig,
        syncFormSubmissions: input.syncFormSubmissions ?? true,
        syncLeadGates: input.syncLeadGates ?? true,
        consecutiveFailures: 0,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return serializeEspConnection(inserted, profileSlug);
  });

  return {
    connection: created,
    generatedSigningSecret,
  };
}

export async function updateEspConnection(
  input: {
    workspaceId: string;
    connectionId: string;
    label?: string;
    profileId?: string | null;
    isEnabled?: boolean;
    secret?: string;
    config?: unknown;
    syncFormSubmissions?: boolean;
    syncLeadGates?: boolean;
  },
  options: { db?: Database; dnsLookup?: DnsLookupFn; now?: Date } = {}
): Promise<SerializedEspConnection> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const [existing] = await db
    .select()
    .from(espConnections)
    .where(
      and(
        eq(espConnections.id, input.connectionId),
        eq(espConnections.workspaceId, input.workspaceId)
      )
    )
    .limit(1);

  if (!existing) {
    throw new EspServiceError("NOT_FOUND", "ESP connection not found.");
  }

  let validatedConfig: EspConnectionConfig | undefined;
  if (input.config !== undefined) {
    try {
      validatedConfig = parseProviderConfig(existing.provider, input.config);
    } catch (err) {
      throw new EspServiceError("BAD_REQUEST", formatConfigValidationError(err));
    }

    if (isWebhookConfig(existing.provider, validatedConfig)) {
      try {
        await assertSafeWebhookUrl(validatedConfig.targetUrl, options.dnsLookup);
      } catch (err) {
        throw new EspServiceError(
          "BAD_REQUEST",
          err instanceof Error ? err.message : "Webhook URL failed security validation."
        );
      }
    }
  }

  const nextLabel = input.label !== undefined ? input.label.trim() : undefined;
  if (nextLabel !== undefined && (nextLabel.length < 1 || nextLabel.length > 80)) {
    throw new EspServiceError("BAD_REQUEST", "Connection label must be between 1 and 80 characters.");
  }

  let nextSecretEnc: string | undefined;
  let nextSecretHint: string | undefined;
  const trimmedSecret = input.secret?.trim();
  if (trimmedSecret) {
    if (!isTokenEncryptionConfigured()) {
      throw new EspServiceError(
        "PRECONDITION_FAILED",
        "TOKEN_ENCRYPTION_KEY is not configured on this server."
      );
    }
    const minLen = existing.provider === "WEBHOOK" ? 8 : 6;
    if (trimmedSecret.length < minLen || trimmedSecret.length > 512) {
      throw new EspServiceError(
        "BAD_REQUEST",
        `Credential must be between ${minLen} and 512 characters.`
      );
    }
    nextSecretEnc = encryptSecret(trimmedSecret);
    nextSecretHint = maskSecretHint(trimmedSecret);
  }

  return db.transaction(async (tx) => {
    const [lockedWorkspace] = await tx
      .select({
        id: workspaces.id,
        subscriptionStatus: workspaces.subscriptionStatus,
        accessExpiresAt: workspaces.accessExpiresAt,
        graceEndsAt: workspaces.graceEndsAt,
      })
      .from(workspaces)
      .where(eq(workspaces.id, input.workspaceId))
      .for("update")
      .limit(1);

    if (!lockedWorkspace) {
      throw new EspServiceError("NOT_FOUND", "Workspace not found.");
    }

    if (
      lockedWorkspace.subscriptionStatus === "PROSPECT" ||
      !isWorkspaceFullAccess(lockedWorkspace, now)
    ) {
      throw new EspServiceError(
        "FORBIDDEN",
        "ESP connections cannot be modified while the workspace is in Lite or Prospect mode."
      );
    }

    let resolvedProfileId = existing.profileId;
    let profileSlug: string | null = null;
    if (input.profileId !== undefined) {
      resolvedProfileId = input.profileId;
    }

    if (resolvedProfileId) {
      const [profileRow] = await tx
        .select({ id: profiles.id, slug: profiles.slug })
        .from(profiles)
        .where(
          and(
            eq(profiles.id, resolvedProfileId),
            eq(profiles.workspaceId, input.workspaceId)
          )
        )
        .limit(1);
      if (!profileRow) {
        throw new EspServiceError("NOT_FOUND", "Selected profile not found in this workspace.");
      }
      profileSlug = profileRow.slug;
    }

    const shouldResetFailures =
      input.isEnabled === true || nextSecretEnc !== undefined || validatedConfig !== undefined;

    const [updated] = await tx
      .update(espConnections)
      .set({
        ...(nextLabel !== undefined ? { label: nextLabel } : {}),
        ...(input.profileId !== undefined ? { profileId: resolvedProfileId } : {}),
        ...(input.isEnabled !== undefined ? { isEnabled: input.isEnabled } : {}),
        ...(nextSecretEnc !== undefined ? { secretEnc: nextSecretEnc, secretHint: nextSecretHint } : {}),
        ...(validatedConfig !== undefined ? { config: validatedConfig } : {}),
        ...(input.syncFormSubmissions !== undefined
          ? { syncFormSubmissions: input.syncFormSubmissions }
          : {}),
        ...(input.syncLeadGates !== undefined ? { syncLeadGates: input.syncLeadGates } : {}),
        ...(shouldResetFailures ? { consecutiveFailures: 0, lastError: null } : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(espConnections.id, input.connectionId),
          eq(espConnections.workspaceId, input.workspaceId)
        )
      )
      .returning();

    if (!updated) {
      throw new EspServiceError("NOT_FOUND", "ESP connection not found.");
    }

    return serializeEspConnection(updated, profileSlug);
  });
}

export async function rotateWebhookSigningSecret(
  input: {
    workspaceId: string;
    connectionId: string;
  },
  options: { db?: Database; now?: Date } = {}
): Promise<{
  connection: SerializedEspConnection;
  signingSecret: string;
}> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  if (!isTokenEncryptionConfigured()) {
    throw new EspServiceError(
      "PRECONDITION_FAILED",
      "TOKEN_ENCRYPTION_KEY is not configured on this server."
    );
  }

  const signingSecret = generateWebhookSigningSecret();
  const secretEnc = encryptSecret(signingSecret);
  const secretHint = maskSecretHint(signingSecret);

  const connection = await db.transaction(async (tx) => {
    const [lockedWorkspace] = await tx
      .select({
        id: workspaces.id,
        subscriptionStatus: workspaces.subscriptionStatus,
        accessExpiresAt: workspaces.accessExpiresAt,
        graceEndsAt: workspaces.graceEndsAt,
      })
      .from(workspaces)
      .where(eq(workspaces.id, input.workspaceId))
      .for("update")
      .limit(1);

    if (!lockedWorkspace) {
      throw new EspServiceError("NOT_FOUND", "Workspace not found.");
    }

    if (
      lockedWorkspace.subscriptionStatus === "PROSPECT" ||
      !isWorkspaceFullAccess(lockedWorkspace, now)
    ) {
      throw new EspServiceError(
        "FORBIDDEN",
        "Webhook signing secrets cannot be rotated in Lite or Prospect mode."
      );
    }

    const [existing] = await tx
      .select()
      .from(espConnections)
      .where(
        and(
          eq(espConnections.id, input.connectionId),
          eq(espConnections.workspaceId, input.workspaceId)
        )
      )
      .limit(1);

    if (!existing) {
      throw new EspServiceError("NOT_FOUND", "ESP connection not found.");
    }

    if (existing.provider !== "WEBHOOK") {
      throw new EspServiceError(
        "BAD_REQUEST",
        "Signing secret rotation is only supported for Custom Webhook connections."
      );
    }

    let profileSlug: string | null = null;
    if (existing.profileId) {
      const [profileRow] = await tx
        .select({ slug: profiles.slug })
        .from(profiles)
        .where(eq(profiles.id, existing.profileId))
        .limit(1);
      profileSlug = profileRow?.slug ?? null;
    }

    const [updated] = await tx
      .update(espConnections)
      .set({
        secretEnc,
        secretHint,
        consecutiveFailures: 0,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(espConnections.id, existing.id))
      .returning();

    return serializeEspConnection(updated, profileSlug);
  });

  return { connection, signingSecret };
}

export async function deleteEspConnection(
  input: { workspaceId: string; connectionId: string },
  options: { db?: Database } = {}
): Promise<{ deleted: true; id: string }> {
  const db = options.db ?? getDb();
  const [deleted] = await db
    .delete(espConnections)
    .where(
      and(
        eq(espConnections.id, input.connectionId),
        eq(espConnections.workspaceId, input.workspaceId)
      )
    )
    .returning({ id: espConnections.id });

  if (!deleted) {
    throw new EspServiceError("NOT_FOUND", "ESP connection not found.");
  }

  return { deleted: true, id: deleted.id };
}

export async function listConnectionDeliveryLogs(
  input: { workspaceId: string; connectionId: string; limit?: number },
  options: { db?: Database } = {}
): Promise<SerializedEspDeliveryLog[]> {
  const env = getEnv();
  const db = options.db ?? getDb();

  const [conn] = await db
    .select({ id: espConnections.id })
    .from(espConnections)
    .where(
      and(
        eq(espConnections.id, input.connectionId),
        eq(espConnections.workspaceId, input.workspaceId)
      )
    )
    .limit(1);

  if (!conn) {
    throw new EspServiceError("NOT_FOUND", "ESP connection not found.");
  }

  const limit = Math.max(1, Math.min(env.ESP_RECENT_LOGS_LIMIT, input.limit ?? env.ESP_RECENT_LOGS_LIMIT));
  const rows = await db
    .select()
    .from(espDeliveryLogs)
    .where(
      and(
        eq(espDeliveryLogs.connectionId, input.connectionId),
        eq(espDeliveryLogs.workspaceId, input.workspaceId)
      )
    )
    .orderBy(desc(espDeliveryLogs.createdAt))
    .limit(limit);

  return rows.map(serializeEspDeliveryLog);
}

/**
 * Dispatches a single lead payload to the configured ESP provider or Custom Webhook.
 */
export async function deliverLeadToProvider(
  connection: Pick<typeof espConnections.$inferSelect, "provider" | "config">,
  secret: string,
  payload: EspLeadPayload,
  options: { fetcher?: typeof fetch; dnsLookup?: DnsLookupFn; now?: Date } = {}
): Promise<PinnedJsonResponse> {
  const env = getEnv();
  const now = options.now ?? new Date();
  const userAgent = `${env.APP_NAME}-ESP/1.0`;

  if (isMailchimpConfig(connection.provider, connection.config)) {
    const email = payload.submission.email?.trim().toLowerCase();
    if (!email) {
      throw new EspServiceError("BAD_REQUEST", "Mailchimp requires an email address.");
    }
    const subscriberHash = createHash("md5").update(email).digest("hex");
    const mailchimpDomain = env.ESP_MAILCHIMP_API_DOMAIN.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
    const memberUrl = `https://${connection.config.datacenter}.${mailchimpDomain}/3.0/lists/${encodeURIComponent(connection.config.listId)}/members/${subscriberHash}`;
    const authHeader = `Basic ${Buffer.from(`anystring:${secret}`).toString("base64")}`;
    const { firstName, lastName } = extractNameParts(payload.submission.answers);
    const mergeFields: Record<string, string> = {};
    if (firstName) mergeFields.FNAME = firstName;
    if (lastName) mergeFields.LNAME = lastName;

    const body: Record<string, unknown> = {
      email_address: email,
      status_if_new: connection.config.doubleOptIn ? "pending" : "subscribed",
    };
    if (Object.keys(mergeFields).length > 0) {
      body.merge_fields = mergeFields;
    }

    const upsertRes = await executePinnedJsonRequest({
      url: memberUrl,
      method: "PUT",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/json",
        "User-Agent": userAgent,
      },
      body: JSON.stringify(body),
      requireHttps: true,
      validatePublicHost: !options.fetcher,
      dnsLookup: options.dnsLookup,
      fetcher: options.fetcher,
    });

    if (!upsertRes.ok || !connection.config.tag) {
      return upsertRes;
    }

    return executePinnedJsonRequest({
      url: `${memberUrl}/tags`,
      method: "POST",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/json",
        "User-Agent": userAgent,
      },
      body: JSON.stringify({
        tags: [{ name: connection.config.tag, status: "active" }],
      }),
      requireHttps: true,
      validatePublicHost: !options.fetcher,
      dnsLookup: options.dnsLookup,
      fetcher: options.fetcher,
    });
  }

  if (isKitConfig(connection.provider, connection.config)) {
    const email = payload.submission.email?.trim().toLowerCase();
    if (!email) {
      throw new EspServiceError("BAD_REQUEST", "Kit requires an email address.");
    }
    const baseUrl = env.ESP_KIT_API_BASE_URL.replace(/\/$/, "");
    const { firstName } = extractNameParts(payload.submission.answers);
    const headers = {
      "X-Kit-Api-Key": secret,
      "Content-Type": "application/json",
      "User-Agent": userAgent,
    };

    const createRes = await executePinnedJsonRequest({
      url: `${baseUrl}/v4/subscribers`,
      method: "POST",
      headers,
      body: JSON.stringify({
        email_address: email,
        ...(firstName ? { first_name: firstName } : {}),
        state: "active",
      }),
      requireHttps: true,
      validatePublicHost: !options.fetcher,
      dnsLookup: options.dnsLookup,
      fetcher: options.fetcher,
    });

    if (!createRes.ok) {
      return createRes;
    }

    if (connection.config.formId) {
      const formRes = await executePinnedJsonRequest({
        url: `${baseUrl}/v4/forms/${encodeURIComponent(connection.config.formId)}/subscribers`,
        method: "POST",
        headers,
        body: JSON.stringify({ email_address: email }),
        requireHttps: true,
        validatePublicHost: !options.fetcher,
        dnsLookup: options.dnsLookup,
        fetcher: options.fetcher,
      });
      if (!formRes.ok) {
        return formRes;
      }
    }

    if (connection.config.tagId) {
      const tagRes = await executePinnedJsonRequest({
        url: `${baseUrl}/v4/tags/${encodeURIComponent(connection.config.tagId)}/subscribers`,
        method: "POST",
        headers,
        body: JSON.stringify({ email_address: email }),
        requireHttps: true,
        validatePublicHost: !options.fetcher,
        dnsLookup: options.dnsLookup,
        fetcher: options.fetcher,
      });
      if (!tagRes.ok) {
        return tagRes;
      }
    }

    return createRes;
  }

  if (isBeehiivConfig(connection.provider, connection.config)) {
    const email = payload.submission.email?.trim().toLowerCase();
    if (!email) {
      throw new EspServiceError("BAD_REQUEST", "Beehiiv requires an email address.");
    }
    const baseUrl = env.ESP_BEEHIIV_API_BASE_URL.replace(/\/$/, "");
    const url = `${baseUrl}/v2/publications/${encodeURIComponent(connection.config.publicationId)}/subscriptions`;

    return executePinnedJsonRequest({
      url,
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
        "User-Agent": userAgent,
      },
      body: JSON.stringify({
        email,
        reactivate_existing: false,
        send_welcome_email: Boolean(connection.config.sendWelcomeEmail),
        ...(connection.config.utmSource ? { utm_source: connection.config.utmSource } : {}),
      }),
      requireHttps: true,
      validatePublicHost: !options.fetcher,
      dnsLookup: options.dnsLookup,
      fetcher: options.fetcher,
    });
  }

  if (isWebhookConfig(connection.provider, connection.config)) {
    const rawBody = JSON.stringify(payload);
    const webhookId = payload.deliveryId;
    const webhookTimestamp = String(Math.floor(now.getTime() / 1000));
    const webhookSignature = signStandardWebhookPayload({
      webhookId,
      webhookTimestamp,
      rawBody,
      secret,
    });

    return executePinnedJsonRequest({
      url: connection.config.targetUrl,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": `${env.APP_NAME}-Webhook/1.0`,
        "webhook-id": webhookId,
        "webhook-timestamp": webhookTimestamp,
        "webhook-signature": webhookSignature,
      },
      body: rawBody,
      requireHttps: true,
      validatePublicHost: true,
      rejectPlatformHosts: true,
      dnsLookup: options.dnsLookup,
      fetcher: options.fetcher,
    });
  }

  throw new EspServiceError("BAD_REQUEST", `Unsupported ESP provider: ${connection.provider}`);
}

export interface ProcessEspSyncResult {
  processed: number;
  delivered: number;
  skipped: number;
  failed: number;
  retryableFailures: number;
}

/**
 * BullMQ job handler: delivers a captured FORM or LEAD_GATE submission to all
 * matching enabled ESP connections with idempotency, retry classification,
 * Lite-mode pause, and auto-disable circuit breaker.
 */
export async function processEspSyncForSubmission(
  submissionId: string,
  options: EspDeliveryRuntimeOptions & { attempt?: number; maxAttempts?: number } = {}
): Promise<ProcessEspSyncResult> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const attempt = options.attempt ?? 1;
  const maxAttempts = options.maxAttempts ?? env.ESP_DELIVERY_MAX_ATTEMPTS;

  const [record] = await db
    .select({
      submission: formSubmissions,
      profile: profiles,
      block: blocks,
      workspace: workspaces,
      ownerDeletedAt: users.deletedAt,
    })
    .from(formSubmissions)
    .innerJoin(profiles, eq(profiles.id, formSubmissions.profileId))
    .innerJoin(blocks, eq(blocks.id, formSubmissions.blockId))
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(eq(formSubmissions.id, submissionId))
    .limit(1);

  if (!record) {
    return { processed: 0, delivered: 0, skipped: 0, failed: 0, retryableFailures: 0 };
  }

  // Respect account deletion, moderation suspension, Prospect state, and Lite mode
  if (
    record.ownerDeletedAt !== null ||
    record.profile.isSuspended ||
    record.workspace.subscriptionStatus === "PROSPECT" ||
    !isWorkspaceFullAccess(record.workspace, now)
  ) {
    return { processed: 0, delivered: 0, skipped: 0, failed: 0, retryableFailures: 0 };
  }

  const sourceCondition =
    record.submission.sourceType === "FORM"
      ? eq(espConnections.syncFormSubmissions, true)
      : eq(espConnections.syncLeadGates, true);

  const matchingConnections = await db
    .select()
    .from(espConnections)
    .where(
      and(
        eq(espConnections.workspaceId, record.workspace.id),
        eq(espConnections.isEnabled, true),
        or(
          isNull(espConnections.profileId),
          eq(espConnections.profileId, record.profile.id)
        ),
        sourceCondition
      )
    );

  if (matchingConnections.length === 0) {
    return { processed: 0, delivered: 0, skipped: 0, failed: 0, retryableFailures: 0 };
  }

  const answers = normalizeAnswersMap(record.submission.answers);
  let processed = 0;
  let delivered = 0;
  let skipped = 0;
  let failed = 0;
  let retryableFailures = 0;

  for (const conn of matchingConnections) {
    // Ensure idempotent delivery log row for (connectionId, submissionId)
    await db
      .insert(espDeliveryLogs)
      .values({
        workspaceId: record.workspace.id,
        connectionId: conn.id,
        submissionId: record.submission.id,
        status: "PENDING",
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({
        target: [espDeliveryLogs.connectionId, espDeliveryLogs.submissionId],
      });

    const [logRow] = await db
      .select()
      .from(espDeliveryLogs)
      .where(
        and(
          eq(espDeliveryLogs.connectionId, conn.id),
          eq(espDeliveryLogs.submissionId, record.submission.id)
        )
      )
      .limit(1);

    if (!logRow) {
      continue;
    }

    if (logRow.status === "DELIVERED" || logRow.status === "SKIPPED") {
      continue;
    }

    processed += 1;

    const providerMeta = getEspProviderMeta(conn.provider);
    if (providerMeta.requiresEmail && !record.submission.email) {
      await db
        .update(espDeliveryLogs)
        .set({
          status: "SKIPPED",
          attempts: attempt,
          httpStatus: null,
          errorMessage: `${providerMeta.name} skipped because the submission has no email address.`,
          updatedAt: now,
        })
        .where(eq(espDeliveryLogs.id, logRow.id));
      skipped += 1;
      continue;
    }

    let decryptedSecret: string;
    try {
      decryptedSecret = decryptSecret(conn.secretEnc);
    } catch (err) {
      const message =
        err instanceof Error
          ? `Credential decryption failed: ${err.message}`
          : "Credential decryption failed.";
      await recordPermanentFailure({
        db,
        connectionId: conn.id,
        logId: logRow.id,
        attempt,
        httpStatus: null,
        errorMessage: message,
        now,
        autoDisableThreshold: env.ESP_AUTO_DISABLE_FAILURE_THRESHOLD,
      });
      failed += 1;
      continue;
    }

    const payload: EspLeadPayload = {
      event: "lead.captured",
      deliveryId: `msg_${logRow.id}`,
      occurredAt: now.toISOString(),
      workspaceId: record.workspace.id,
      profile: {
        id: record.profile.id,
        slug: record.profile.slug,
        displayName: record.profile.displayName,
      },
      block: {
        id: record.block.id,
        title: record.block.title,
      },
      submission: {
        id: record.submission.id,
        sourceType: record.submission.sourceType,
        email: record.submission.email,
        answers,
        createdAt: record.submission.createdAt.toISOString(),
      },
    };

    try {
      const response = await deliverLeadToProvider(conn, decryptedSecret, payload, {
        fetcher: options.fetcher,
        dnsLookup: options.dnsLookup,
        now,
      });

      if (response.ok) {
        await db
          .update(espDeliveryLogs)
          .set({
            status: "DELIVERED",
            attempts: attempt,
            httpStatus: response.status,
            errorMessage: null,
            deliveredAt: now,
            updatedAt: now,
          })
          .where(eq(espDeliveryLogs.id, logRow.id));

        await db
          .update(espConnections)
          .set({
            lastSyncedAt: now,
            lastError: null,
            consecutiveFailures: 0,
            updatedAt: now,
          })
          .where(eq(espConnections.id, conn.id));

        delivered += 1;
        continue;
      }

      const errorMessage = formatProviderError(conn.provider, response);
      const transient = !response.redirectBlocked && isTransientHttpStatus(response.status);

      if (transient && attempt < maxAttempts) {
        await db
          .update(espDeliveryLogs)
          .set({
            status: "PENDING",
            attempts: attempt,
            httpStatus: response.status,
            errorMessage,
            updatedAt: now,
          })
          .where(eq(espDeliveryLogs.id, logRow.id));
        retryableFailures += 1;
      } else {
        await recordPermanentFailure({
          db,
          connectionId: conn.id,
          logId: logRow.id,
          attempt,
          httpStatus: response.status,
          errorMessage,
          now,
          autoDisableThreshold: env.ESP_AUTO_DISABLE_FAILURE_THRESHOLD,
        });
        failed += 1;
      }
    } catch (err) {
      const errorMessage = (err instanceof Error ? err.message : "Network delivery error").slice(
        0,
        500
      );
      const isPolicyRejection =
        err instanceof EspServiceError ||
        /https:\/\/|private|reserved|platform's own hostnames|embedded credentials|standard HTTPS port/i.test(
          errorMessage
        );

      if (!isPolicyRejection && attempt < maxAttempts) {
        await db
          .update(espDeliveryLogs)
          .set({
            status: "PENDING",
            attempts: attempt,
            httpStatus: null,
            errorMessage,
            updatedAt: now,
          })
          .where(eq(espDeliveryLogs.id, logRow.id));
        retryableFailures += 1;
      } else {
        await recordPermanentFailure({
          db,
          connectionId: conn.id,
          logId: logRow.id,
          attempt,
          httpStatus: null,
          errorMessage,
          now,
          autoDisableThreshold: env.ESP_AUTO_DISABLE_FAILURE_THRESHOLD,
        });
        failed += 1;
      }
    }
  }

  if (retryableFailures > 0) {
    logger.warn(
      { submissionId, attempt, maxAttempts, retryableFailures },
      "ESP delivery encountered transient failures; scheduling retry"
    );
    throw new TransientEspDeliveryError(
      `${retryableFailures} ESP connection(s) encountered transient failures on attempt ${attempt}/${maxAttempts}.`,
      retryableFailures
    );
  }

  return { processed, delivered, skipped, failed, retryableFailures };
}

async function recordPermanentFailure(input: {
  db: Database;
  connectionId: string;
  logId: string;
  attempt: number;
  httpStatus: number | null;
  errorMessage: string;
  now: Date;
  autoDisableThreshold: number;
}): Promise<void> {
  await input.db
    .update(espDeliveryLogs)
    .set({
      status: "FAILED",
      attempts: input.attempt,
      httpStatus: input.httpStatus,
      errorMessage: input.errorMessage,
      updatedAt: input.now,
    })
    .where(eq(espDeliveryLogs.id, input.logId));

  const [updatedConn] = await input.db
    .update(espConnections)
    .set({
      consecutiveFailures: sql`${espConnections.consecutiveFailures} + 1`,
      lastError: input.errorMessage,
      updatedAt: input.now,
    })
    .where(eq(espConnections.id, input.connectionId))
    .returning({ consecutiveFailures: espConnections.consecutiveFailures });

  if (updatedConn && updatedConn.consecutiveFailures >= input.autoDisableThreshold) {
    const pausedMessage = `Auto-paused after ${updatedConn.consecutiveFailures} consecutive failures. Last error: ${input.errorMessage}`.slice(
      0,
      500
    );
    await input.db
      .update(espConnections)
      .set({
        isEnabled: false,
        lastError: pausedMessage,
        updatedAt: input.now,
      })
      .where(eq(espConnections.id, input.connectionId));
  }
}

/**
 * Sends a non-destructive connectivity check (GET account/list/publication for managed ESPs,
 * or signed `lead.test` POST for Custom Webhooks) and records an esp_delivery_logs row.
 */
export async function testEspConnection(
  input: { workspaceId: string; connectionId: string },
  options: EspDeliveryRuntimeOptions = {}
): Promise<{ ok: boolean; httpStatus: number | null; message: string }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const [record] = await db
    .select({
      connection: espConnections,
      workspace: workspaces,
    })
    .from(espConnections)
    .innerJoin(workspaces, eq(workspaces.id, espConnections.workspaceId))
    .where(
      and(
        eq(espConnections.id, input.connectionId),
        eq(espConnections.workspaceId, input.workspaceId)
      )
    )
    .limit(1);

  if (!record) {
    throw new EspServiceError("NOT_FOUND", "ESP connection not found.");
  }

  if (
    record.workspace.subscriptionStatus === "PROSPECT" ||
    !isWorkspaceFullAccess(record.workspace, now)
  ) {
    throw new EspServiceError(
      "FORBIDDEN",
      "Testing ESP connections is unavailable in Lite or Prospect mode."
    );
  }

  let secret: string;
  try {
    secret = decryptSecret(record.connection.secretEnc);
  } catch (err) {
    throw new EspServiceError(
      "PRECONDITION_FAILED",
      err instanceof Error ? err.message : "Could not decrypt connection credentials."
    );
  }

  const userAgent = `${env.APP_NAME}-ESP/1.0`;
  let response: PinnedJsonResponse | null = null;
  let errorMessage: string | null = null;

  try {
    const conn = record.connection;
    if (isMailchimpConfig(conn.provider, conn.config)) {
      const domain = env.ESP_MAILCHIMP_API_DOMAIN.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
      response = await executePinnedJsonRequest({
        url: `https://${conn.config.datacenter}.${domain}/3.0/lists/${encodeURIComponent(conn.config.listId)}`,
        method: "GET",
        headers: {
          Authorization: `Basic ${Buffer.from(`anystring:${secret}`).toString("base64")}`,
          "User-Agent": userAgent,
        },
        requireHttps: true,
        validatePublicHost: !options.fetcher,
        dnsLookup: options.dnsLookup,
        fetcher: options.fetcher,
      });
    } else if (isKitConfig(conn.provider, conn.config)) {
      const baseUrl = env.ESP_KIT_API_BASE_URL.replace(/\/$/, "");
      response = await executePinnedJsonRequest({
        url: `${baseUrl}/v4/account`,
        method: "GET",
        headers: {
          "X-Kit-Api-Key": secret,
          "User-Agent": userAgent,
        },
        requireHttps: true,
        validatePublicHost: !options.fetcher,
        dnsLookup: options.dnsLookup,
        fetcher: options.fetcher,
      });
    } else if (isBeehiivConfig(conn.provider, conn.config)) {
      const baseUrl = env.ESP_BEEHIIV_API_BASE_URL.replace(/\/$/, "");
      response = await executePinnedJsonRequest({
        url: `${baseUrl}/v2/publications/${encodeURIComponent(conn.config.publicationId)}`,
        method: "GET",
        headers: {
          Authorization: `Bearer ${secret}`,
          "User-Agent": userAgent,
        },
        requireHttps: true,
        validatePublicHost: !options.fetcher,
        dnsLookup: options.dnsLookup,
        fetcher: options.fetcher,
      });
    } else if (isWebhookConfig(conn.provider, conn.config)) {
      const [sampleProfile] = await db
        .select({ id: profiles.id, slug: profiles.slug, displayName: profiles.displayName })
        .from(profiles)
        .where(
          conn.profileId
            ? eq(profiles.id, conn.profileId)
            : eq(profiles.workspaceId, record.workspace.id)
        )
        .limit(1);

      const testPayload: EspLeadPayload = {
        event: "lead.test",
        deliveryId: `msg_test_${randomUUID()}`,
        occurredAt: now.toISOString(),
        workspaceId: record.workspace.id,
        profile: sampleProfile ?? {
          id: record.workspace.id,
          slug: "sample-profile",
          displayName: record.workspace.name,
        },
        block: {
          id: record.connection.id,
          title: "Test Lead Capture",
        },
        submission: {
          id: null,
          sourceType: "FORM",
          email: "test-lead@example.com",
          answers: { name: "Test Visitor", email: "test-lead@example.com" },
          createdAt: now.toISOString(),
        },
      };

      response = await deliverLeadToProvider(conn, secret, testPayload, {
        fetcher: options.fetcher,
        dnsLookup: options.dnsLookup,
        now,
      });
    }
  } catch (err) {
    errorMessage = (err instanceof Error ? err.message : "Connection test failed.").slice(0, 500);
  }

  const ok = Boolean(response?.ok && !errorMessage);
  const httpStatus = response?.status ?? null;
  const finalMessage = ok
    ? `Connected successfully (HTTP ${httpStatus}).`
    : errorMessage ??
      (response
        ? formatProviderError(record.connection.provider, response)
        : "Connection test failed.");

  await db.insert(espDeliveryLogs).values({
    workspaceId: record.workspace.id,
    connectionId: record.connection.id,
    submissionId: null,
    status: ok ? "DELIVERED" : "FAILED",
    attempts: 1,
    httpStatus,
    errorMessage: ok ? null : finalMessage,
    deliveredAt: ok ? now : null,
    createdAt: now,
    updatedAt: now,
  });

  if (ok) {
    await db
      .update(espConnections)
      .set({
        lastSyncedAt: now,
        lastError: null,
        consecutiveFailures: 0,
        updatedAt: now,
      })
      .where(eq(espConnections.id, record.connection.id));
  } else {
    await db
      .update(espConnections)
      .set({
        lastError: finalMessage,
        updatedAt: now,
      })
      .where(eq(espConnections.id, record.connection.id));
  }

  return { ok, httpStatus, message: finalMessage };
}
