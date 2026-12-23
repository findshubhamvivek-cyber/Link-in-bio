import { NextResponse } from "next/server";
import { z } from "zod";
import { ClaimServiceError, optOutAndRemoveProspect } from "@/lib/growth/claim-service";
import { extractClientIp } from "@/lib/trust/crypto";
import { isTrustedMutationOrigin } from "@/lib/trust/origin";

const removeSchema = z.object({
  token: z.string().min(16).max(200),
});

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

  const parsed = removeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid removal token." },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  try {
    const result = await optOutAndRemoveProspect({
      rawToken: parsed.data.token,
      clientIp: extractClientIp(request.headers),
    });

    return NextResponse.json(
      { removed: true, slug: result.slug },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    if (error instanceof ClaimServiceError) {
      const status =
        error.code === "RATE_LIMITED"
          ? 429
          : error.code === "INVALID_TOKEN"
            ? 404
            : 400;
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status, headers: { "Cache-Control": "private, no-store" } }
      );
    }
    return NextResponse.json(
      { error: "Could not process removal request." },
      { status: 500, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}
