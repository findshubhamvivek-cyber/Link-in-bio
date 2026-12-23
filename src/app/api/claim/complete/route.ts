import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuth } from "@/lib/auth";
import { ClaimServiceError, completeClaimWithCode } from "@/lib/growth/claim-service";
import { extractClientIp } from "@/lib/trust/crypto";
import { isTrustedMutationOrigin } from "@/lib/trust/origin";

const completeClaimSchema = z.object({
  token: z.string().min(16).max(200),
  email: z.string().email().max(254),
  code: z.string().regex(/^\d{6}$/, "Expected 6-digit verification code"),
  name: z.string().trim().min(1).max(120).optional(),
  password: z.string().min(1).max(256).optional(),
  timezone: z.string().max(80).optional(),
  turnstileToken: z.string().max(4096).optional(),
});

function statusForClaimError(code: ClaimServiceError["code"]): number {
  switch (code) {
    case "RATE_LIMITED":
    case "CODE_LOCKED":
      return 429;
    case "INVALID_TOKEN":
      return 404;
    case "LOGIN_REQUIRED":
      return 409;
    default:
      return 400;
  }
}

export async function POST(request: Request) {
  if (!isTrustedMutationOrigin(request)) {
    return NextResponse.json(
      { error: "Cross-site mutation rejected." },
      { status: 403, headers: { "Cache-Control": "private, no-store" } }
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

  const parsed = completeClaimSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid claim submission." },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const session = await getAuth().api.getSession({ headers: request.headers });
  const clientIp = extractClientIp(request.headers);

  try {
    const result = await completeClaimWithCode({
      rawToken: parsed.data.token,
      email: parsed.data.email,
      code: parsed.data.code,
      name: parsed.data.name,
      password: parsed.data.password,
      timezone: parsed.data.timezone,
      authenticatedUserId: session?.user?.id ?? null,
      clientIp,
      turnstileToken: parsed.data.turnstileToken,
    });

    const headers = new Headers({
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
    });
    for (const cookie of result.setCookies) {
      headers.append("Set-Cookie", cookie);
    }

    return new Response(
      JSON.stringify({
        outcome: result.outcome,
        message: result.message,
        slug: result.slug,
        profileId: result.profileId,
        grantedUntil: result.grantedUntil?.toISOString() ?? null,
        showReactivationCta: Boolean(result.showReactivationCta),
      }),
      { status: 200, headers }
    );
  } catch (error) {
    if (error instanceof ClaimServiceError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        {
          status: statusForClaimError(error.code),
          headers: { "Cache-Control": "private, no-store" },
        }
      );
    }
    return NextResponse.json(
      { error: "Could not complete page claim." },
      { status: 500, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}
