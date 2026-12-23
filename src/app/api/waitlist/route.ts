import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { getDb } from "@/db";
import { waitlistEntries } from "@/db/schema";
import { extractClientIp } from "@/lib/trust/crypto";
import { isDisposableEmail } from "@/lib/trust/disposable-email";
import { isTrustedMutationOrigin } from "@/lib/trust/origin";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { verifyTurnstileToken } from "@/lib/trust/turnstile";

const waitlistSchema = z.object({
  email: z.string().email().max(254),
  source: z.string().trim().max(64).default("organic_signup"),
  turnstileToken: z.string().max(4096).optional(),
});

export async function POST(request: Request) {
  if (!isTrustedMutationOrigin(request)) {
    return NextResponse.json(
      { error: "Cross-site mutation rejected." },
      { status: 403, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const env = getEnv();
  const clientIp = extractClientIp(request.headers);
  const rate = await checkRateLimit({
    namespace: "waitlist",
    identifier: clientIp,
    limit: env.RATE_LIMIT_AUTH_MAX,
    windowSeconds: env.RATE_LIMIT_AUTH_WINDOW_SECONDS,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a moment and try again." },
      { status: 429, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const parsed = waitlistSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Enter a valid email address." },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  if (env.TURNSTILE_SECRET_KEY) {
    const turnstile = await verifyTurnstileToken({
      token: parsed.data.turnstileToken ?? "",
      remoteIp: clientIp,
    });
    if (!turnstile.success) {
      return NextResponse.json(
        { error: "Human verification failed. Please retry." },
        { status: 400, headers: { "Cache-Control": "private, no-store" } }
      );
    }
  }

  const db = getDb();
  const email = parsed.data.email.trim().toLowerCase();
  if (await isDisposableEmail(email, db)) {
    return NextResponse.json(
      { error: "Disposable email addresses are not permitted." },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  await db
    .insert(waitlistEntries)
    .values({ email, source: parsed.data.source })
    .onConflictDoNothing({ target: waitlistEntries.email });

  return NextResponse.json(
    { joined: true },
    { status: 200, headers: { "Cache-Control": "private, no-store" } }
  );
}
