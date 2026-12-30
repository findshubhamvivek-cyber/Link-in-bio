import { toNextJsHandler } from "better-auth/next-js";
import { NextResponse } from "next/server";
import { getEnv } from "@/config/env";
import { getAuth } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { extractClientIp } from "@/lib/trust/crypto";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { verifyTurnstileToken } from "@/lib/trust/turnstile";

const TURNSTILE_PROTECTED_PATHS = [
  "/api/auth/sign-up/email",
  "/api/auth/sign-in/email",
  "/api/auth/forget-password",
];

function getHandlers() {
  return toNextJsHandler(getAuth());
}

/**
 * Clone response headers safely so immutable Response.redirect() objects
 * (e.g. GET /api/auth/verify-email and OAuth callbacks) never throw TypeError.
 */
function withNoStoreHeader(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function enforceAuthRateLimit(request: Request): Promise<Response | null> {
  const env = getEnv();
  const clientIp = extractClientIp(request.headers);

  const limit = await checkRateLimit({
    namespace: "auth",
    identifier: clientIp,
    limit: env.RATE_LIMIT_AUTH_MAX,
    windowSeconds: env.RATE_LIMIT_AUTH_WINDOW_SECONDS,
  });

  if (!limit.allowed) {
    const message = "Too many authentication requests. Please try again shortly.";
    return NextResponse.json(
      { error: message, message },
      {
        status: 429,
        headers: {
          "Cache-Control": "private, no-store",
          "Retry-After": String(
            Math.max(1, Math.ceil((limit.resetAt.getTime() - Date.now()) / 1000))
          ),
        },
      }
    );
  }

  return null;
}

export async function GET(request: Request) {
  const { GET: authGet } = getHandlers();
  const response = await authGet(request);
  return withNoStoreHeader(response);
}

export async function POST(request: Request) {
  const limited = await enforceAuthRateLimit(request);
  if (limited) return limited;

  const clientIp = extractClientIp(request.headers);
  const pathname = new URL(request.url).pathname;
  if (TURNSTILE_PROTECTED_PATHS.some((protectedPath) => pathname.endsWith(protectedPath))) {
    const turnstileToken = request.headers.get("x-turnstile-token");
    const verification = await verifyTurnstileToken({
      token: turnstileToken,
      remoteIp: clientIp,
    });
    if (!verification.success) {
      const message = "Bot verification failed.";
      return NextResponse.json(
        { error: message, message, codes: verification.errorCodes },
        { status: 403, headers: { "Cache-Control": "private, no-store" } }
      );
    }
  }

  const { POST: authPost } = getHandlers();
  const response = await authPost(request);
  if (response.status >= 400 && response.status !== 401) {
    const cloned = response.clone();
    const preview = await cloned.text().catch(() => "");
    logger.warn(
      {
        pathname,
        status: response.status,
        origin: request.headers.get("origin"),
        referer: request.headers.get("referer"),
        host: request.headers.get("host"),
        xForwardedHost: request.headers.get("x-forwarded-host"),
        secFetchSite: request.headers.get("sec-fetch-site"),
        secFetchMode: request.headers.get("sec-fetch-mode"),
        responsePreview: preview.slice(0, 240),
      },
      "Auth POST request rejected"
    );
  }
  return withNoStoreHeader(response);
}

export async function PUT(request: Request) {
  const limited = await enforceAuthRateLimit(request);
  if (limited) return limited;
  const { PUT: authPut } = getHandlers();
  return withNoStoreHeader(await authPut(request));
}

export async function PATCH(request: Request) {
  const limited = await enforceAuthRateLimit(request);
  if (limited) return limited;
  const { PATCH: authPatch } = getHandlers();
  return withNoStoreHeader(await authPatch(request));
}

export async function DELETE(request: Request) {
  const limited = await enforceAuthRateLimit(request);
  if (limited) return limited;
  const { DELETE: authDelete } = getHandlers();
  return withNoStoreHeader(await authDelete(request));
}
