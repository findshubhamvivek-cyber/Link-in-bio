import { eq } from "drizzle-orm";
import type Redis from "ioredis";
import type { z } from "zod";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { apiKeys, users, workspaces } from "@/db/schema";
import { readBoundedTextBody } from "@/lib/blocks/public-access";
import { getCacheRedis } from "@/lib/redis";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";
import {
  hashApiKey,
  touchApiKeyLastUsedDebounced,
  verifyApiKeyHash,
} from "./keys";
import {
  hasRequiredScope,
  isWriteScope,
  normalizeApiScopes,
  type ApiScope,
} from "./scopes";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

const BASE_SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  Vary: "Authorization",
};

export function apiV1Json(
  payload: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return Response.json(payload, {
    status,
    headers: {
      ...BASE_SECURITY_HEADERS,
      ...(extraHeaders ?? {}),
    },
  });
}

export function apiV1Error(
  status: number,
  code: string,
  message: string,
  details?: unknown,
  extraHeaders?: Record<string, string>
): Response {
  const errorObj: Record<string, unknown> = { code, message };
  if (details !== undefined) {
    errorObj.details = details;
  }
  return apiV1Json({ error: errorObj }, status, extraHeaders);
}

export async function parseApiV1JsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  extraHeaders?: Record<string, string>
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  const env = getEnv();
  const bodyRead = await readBoundedTextBody(request, env.API_V1_MAX_BODY_BYTES);
  if (!bodyRead.ok) {
    return {
      ok: false,
      response: apiV1Error(
        bodyRead.reason === "too_large" ? 413 : 400,
        bodyRead.reason === "too_large" ? "payload_too_large" : "invalid_body",
        bodyRead.reason === "too_large"
          ? `Request body exceeds ${env.API_V1_MAX_BODY_BYTES} bytes.`
          : "Unable to read request body.",
        undefined,
        extraHeaders
      ),
    };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = bodyRead.text.trim().length > 0 ? JSON.parse(bodyRead.text) : {};
  } catch {
    return {
      ok: false,
      response: apiV1Error(
        400,
        "invalid_json",
        "Request body must be valid JSON.",
        undefined,
        extraHeaders
      ),
    };
  }

  const validated = schema.safeParse(parsedRaw);
  if (!validated.success) {
    return {
      ok: false,
      response: apiV1Error(
        400,
        "validation_error",
        validated.error.issues[0]?.message ?? "Request payload failed validation.",
        validated.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
        extraHeaders
      ),
    };
  }

  return { ok: true, data: validated.data };
}

function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const parts = header.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== "bearer") {
    return null;
  }
  const token = parts[1]?.trim() ?? "";
  if (token.length < 24 || token.length > 256) {
    return null;
  }
  return token;
}

export interface ApiV1AuthContext {
  db: Database;
  now: Date;
  apiKey: {
    id: string;
    name: string;
    keyPrefix: string;
    scopes: ApiScope[];
  };
  workspace: typeof workspaces.$inferSelect;
  owner: {
    id: string;
    email: string;
    name: string;
    timezone: string;
    emailVerified: boolean;
  };
  isLiteMode: boolean;
  rateLimitHeaders: Record<string, string>;
}

export async function authenticateApiV1Request(
  request: Request,
  options: {
    requiredScope: ApiScope;
    db?: Database;
    cacheRedis?: Redis;
    now?: Date;
    skipRateLimit?: boolean;
  }
): Promise<{ ok: true; ctx: ApiV1AuthContext } | { ok: false; response: Response }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const cacheRedis = options.cacheRedis ?? getCacheRedis();
  const now = options.now ?? new Date();

  const rawToken = extractBearerToken(request);
  if (!rawToken) {
    return {
      ok: false,
      response: apiV1Error(
        401,
        "unauthorized",
        "Missing or malformed Authorization: Bearer <api_key> header.",
        undefined,
        { "WWW-Authenticate": 'Bearer realm="api-v1"' }
      ),
    };
  }

  const digest = hashApiKey(rawToken);
  const [record] = await db
    .select({
      key: apiKeys,
      workspace: workspaces,
      owner: {
        id: users.id,
        email: users.email,
        name: users.name,
        timezone: users.timezone,
        emailVerified: users.emailVerified,
        deletedAt: users.deletedAt,
      },
    })
    .from(apiKeys)
    .innerJoin(workspaces, eq(workspaces.id, apiKeys.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(eq(apiKeys.keyHash, digest))
    .limit(1);

  if (!record || !verifyApiKeyHash(rawToken, record.key.keyHash)) {
    return {
      ok: false,
      response: apiV1Error(401, "invalid_api_key", "API key is invalid.", undefined, {
        "WWW-Authenticate": 'Bearer realm="api-v1", error="invalid_token"',
      }),
    };
  }

  if (record.key.revokedAt) {
    return {
      ok: false,
      response: apiV1Error(401, "api_key_revoked", "This API key has been revoked.", undefined, {
        "WWW-Authenticate": 'Bearer realm="api-v1", error="invalid_token"',
      }),
    };
  }

  if (record.key.expiresAt && record.key.expiresAt.getTime() <= now.getTime()) {
    return {
      ok: false,
      response: apiV1Error(401, "api_key_expired", "This API key has expired.", undefined, {
        "WWW-Authenticate": 'Bearer realm="api-v1", error="invalid_token"',
      }),
    };
  }

  if (record.owner.deletedAt) {
    return {
      ok: false,
      response: apiV1Error(401, "account_unavailable", "Account is scheduled for deletion."),
    };
  }

  if (record.workspace.subscriptionStatus === "PROSPECT") {
    return {
      ok: false,
      response: apiV1Error(403, "workspace_unclaimed", "Workspace is not active."),
    };
  }

  if (record.workspace.plan !== "PRO") {
    return {
      ok: false,
      response: apiV1Error(
        403,
        "pro_plan_required",
        "Public REST API access requires an active Pro plan."
      ),
    };
  }

  const grantedScopes = normalizeApiScopes(record.key.scopes);
  if (!hasRequiredScope(grantedScopes, options.requiredScope)) {
    return {
      ok: false,
      response: apiV1Error(
        403,
        "insufficient_scope",
        `This endpoint requires the "${options.requiredScope}" scope.`,
        { requiredScope: options.requiredScope }
      ),
    };
  }

  const isLiteMode = !isWorkspaceFullAccess(record.workspace, now);
  if (isLiteMode && isWriteScope(options.requiredScope)) {
    return {
      ok: false,
      response: apiV1Error(
        403,
        "lite_mode_read_only",
        "Workspace is in Lite mode. Write operations are paused until your Pro plan is reactivated."
      ),
    };
  }

  let rateLimitHeaders: Record<string, string> = {};
  if (!options.skipRateLimit) {
    const [keyRate, wsRate] = await Promise.all([
      checkRateLimit({
        namespace: "api_v1_key",
        identifier: record.key.id,
        limit: env.RATE_LIMIT_API_KEY_MAX,
        windowSeconds: env.RATE_LIMIT_API_KEY_WINDOW_SECONDS,
        redis: cacheRedis,
      }),
      checkRateLimit({
        namespace: "api_v1_ws",
        identifier: record.workspace.id,
        limit: env.RATE_LIMIT_API_WORKSPACE_MAX,
        windowSeconds: env.RATE_LIMIT_API_WORKSPACE_WINDOW_SECONDS,
        redis: cacheRedis,
      }),
    ]);

    const binding = !keyRate.allowed
      ? { result: keyRate, limit: env.RATE_LIMIT_API_KEY_MAX }
      : !wsRate.allowed
        ? { result: wsRate, limit: env.RATE_LIMIT_API_WORKSPACE_MAX }
        : keyRate.remaining <= wsRate.remaining
          ? { result: keyRate, limit: env.RATE_LIMIT_API_KEY_MAX }
          : { result: wsRate, limit: env.RATE_LIMIT_API_WORKSPACE_MAX };

    const resetEpochSeconds = Math.ceil(binding.result.resetAt.getTime() / 1000);
    rateLimitHeaders = {
      "X-RateLimit-Limit": String(binding.limit),
      "X-RateLimit-Remaining": String(binding.result.remaining),
      "X-RateLimit-Reset": String(resetEpochSeconds),
    };

    if (!keyRate.allowed || !wsRate.allowed) {
      const retryAfter = Math.max(
        1,
        Math.ceil((binding.result.resetAt.getTime() - Date.now()) / 1000)
      );
      return {
        ok: false,
        response: apiV1Error(
          429,
          "rate_limit_exceeded",
          "API rate limit exceeded. Retry after the reset window.",
          undefined,
          {
            ...rateLimitHeaders,
            "Retry-After": String(retryAfter),
          }
        ),
      };
    }
  }

  // Non-blocking debounced lastUsedAt tracking
  void touchApiKeyLastUsedDebounced(record.key.id, { db, now, cacheRedis });

  return {
    ok: true,
    ctx: {
      db,
      now,
      apiKey: {
        id: record.key.id,
        name: record.key.name,
        keyPrefix: record.key.keyPrefix,
        scopes: grantedScopes,
      },
      workspace: record.workspace,
      owner: {
        id: record.owner.id,
        email: record.owner.email,
        name: record.owner.name,
        timezone: record.owner.timezone,
        emailVerified: record.owner.emailVerified,
      },
      isLiteMode,
      rateLimitHeaders,
    },
  };
}
