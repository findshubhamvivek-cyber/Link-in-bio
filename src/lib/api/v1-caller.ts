import { TRPCError } from "@trpc/server";
import { logger } from "@/lib/logger";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { apiV1Error, type ApiV1AuthContext } from "./v1-auth";

export async function createApiV1Caller(authCtx: ApiV1AuthContext, headers: Headers) {
  const trpcCtx = await createTRPCContext({
    headers,
    skipRateLimit: true,
    workspaceIdOverride: authCtx.workspace.id,
    dbOverride: authCtx.db,
    userOverride: {
      id: authCtx.owner.id,
      email: authCtx.owner.email,
      name: authCtx.owner.name,
      emailVerified: authCtx.owner.emailVerified,
      role: "USER",
      timezone: authCtx.owner.timezone,
      twoFactorEnabled: false,
    },
  });
  return createCaller(trpcCtx);
}

const TRPC_TO_HTTP_STATUS: Record<string, { status: number; code: string }> = {
  BAD_REQUEST: { status: 400, code: "bad_request" },
  UNAUTHORIZED: { status: 401, code: "unauthorized" },
  FORBIDDEN: { status: 403, code: "forbidden" },
  NOT_FOUND: { status: 404, code: "not_found" },
  CONFLICT: { status: 409, code: "conflict" },
  PRECONDITION_FAILED: { status: 412, code: "precondition_failed" },
  PAYLOAD_TOO_LARGE: { status: 413, code: "payload_too_large" },
  TOO_MANY_REQUESTS: { status: 429, code: "rate_limit_exceeded" },
};

export function handleApiV1Error(
  error: unknown,
  rateLimitHeaders?: Record<string, string>
): Response {
  if (error instanceof TRPCError) {
    const mapped = TRPC_TO_HTTP_STATUS[error.code] ?? {
      status: 500,
      code: "internal_error",
    };
    const message =
      mapped.status >= 500 ? "An unexpected internal error occurred." : error.message;
    if (mapped.status >= 500) {
      logger.error({ err: error }, "API v1 internal TRPC error");
    }
    return apiV1Error(mapped.status, mapped.code, message, undefined, rateLimitHeaders);
  }

  logger.error({ err: error }, "API v1 unexpected error");
  return apiV1Error(
    500,
    "internal_error",
    "An unexpected internal error occurred.",
    undefined,
    rateLimitHeaders
  );
}
