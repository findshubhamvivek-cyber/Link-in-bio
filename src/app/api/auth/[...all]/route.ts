import { toNextJsHandler } from "better-auth/next-js";
import { NextResponse } from "next/server";
import { getEnv } from "@/config/env";
import { getAuth } from "@/lib/auth";
import { extractClientIp } from "@/lib/trust/crypto";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { verifyTurnstileToken } from "@/lib/trust/turnstile";

const TURNSTILE_PROTECTED_PATHS = [
  "/api/auth/sign-up/email",
  "/api/auth/sign-in/email",
];

function getHandlers() {
  return toNextJsHandler(getAuth());
}

export async function GET(request: Request) {
  const { GET: authGet } = getHandlers();
  const response = await authGet(request);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function POST(request: Request) {
  const env = getEnv();
  const clientIp = extractClientIp(request.headers);

  const limit = await checkRateLimit({
    namespace: "auth",
    identifier: clientIp,
    limit: env.RATE_LIMIT_AUTH_MAX,
    windowSeconds: env.RATE_LIMIT_AUTH_WINDOW_SECONDS,
  });

  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many authentication requests. Please try again shortly." },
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

  const pathname = new URL(request.url).pathname;
  if (TURNSTILE_PROTECTED_PATHS.some((protectedPath) => pathname.endsWith(protectedPath))) {
    const turnstileToken = request.headers.get("x-turnstile-token");
    const verification = await verifyTurnstileToken({
      token: turnstileToken,
      remoteIp: clientIp,
    });
    if (!verification.success) {
      return NextResponse.json(
        { error: "Bot verification failed.", codes: verification.errorCodes },
        { status: 403, headers: { "Cache-Control": "private, no-store" } }
      );
    }
  }

  const { POST: authPost } = getHandlers();
  const response = await authPost(request);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
