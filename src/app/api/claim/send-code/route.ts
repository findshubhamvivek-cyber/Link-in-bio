import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuth } from "@/lib/auth";
import { ClaimServiceError, sendClaimVerificationCode } from "@/lib/growth/claim-service";
import { extractClientIp } from "@/lib/trust/crypto";
import { isTrustedMutationOrigin } from "@/lib/trust/origin";

const sendCodeSchema = z.object({
  token: z.string().min(16).max(200),
  email: z.string().email().max(254),
  turnstileToken: z.string().max(4096).optional(),
});

function statusForClaimError(code: ClaimServiceError["code"]): number {
  switch (code) {
    case "RATE_LIMITED":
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

  const parsed = sendCodeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Provide a valid claim token and email address." },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const session = await getAuth().api.getSession({ headers: request.headers });
  const clientIp = extractClientIp(request.headers);

  try {
    const result = await sendClaimVerificationCode({
      rawToken: parsed.data.token,
      email: parsed.data.email,
      authenticatedUserId: session?.user?.id ?? null,
      clientIp,
      turnstileToken: parsed.data.turnstileToken,
    });

    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "private, no-store" },
    });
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
      { error: "Could not send verification code." },
      { status: 500, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}
