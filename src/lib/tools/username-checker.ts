import { and, gt, inArray } from "drizzle-orm";
import type Redis from "ioredis";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { getReadDb, type Database } from "@/db";
import { profiles, reservedSlugs, slugRedirects } from "@/db/schema";
import { readBoundedTextBody } from "@/lib/blocks/public-access";
import { extractClientIp, hashIpDaily } from "@/lib/trust/crypto";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import {
  checkSlugAvailability,
  matchesSlugWatchlist,
  validateSlugSyntax,
} from "@/lib/trust/slug";

export interface UsernameAvailabilityResponse {
  input: string;
  normalized: string;
  available: boolean;
  code:
    | "AVAILABLE"
    | "INVALID_FORMAT"
    | "HOMOGLYPH_REJECTED"
    | "RESERVED"
    | "TAKEN"
    | "REDIRECT_LOCKED";
  message: string;
  previewUrl: string | null;
  claimPath: string | null;
  suggestions: string[];
}

function buildHandleCandidateList(rawInput: string, minLength: number, maxLength: number): string[] {
  const cleanedBase = rawInput
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/[-_]{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");

  if (!cleanedBase) return [];

  const trimBase = (suffixLen: number) =>
    cleanedBase.slice(0, Math.max(1, maxLength - suffixLen)).replace(/[-_]+$/g, "");

  const suffixes = ["-hq", "-bio", "-links", "-co", "-studio", "-official", "hq", "io"];
  const prefixes = ["hey-", "its-", "the-", "hi-"];

  const rawCandidates: string[] = [];
  if (cleanedBase.length >= minLength && cleanedBase.length <= maxLength) {
    rawCandidates.push(cleanedBase);
  }
  for (const suffix of suffixes) {
    const base = trimBase(suffix.length);
    if (base) rawCandidates.push(`${base}${suffix}`);
  }
  for (const prefix of prefixes) {
    const base = trimBase(prefix.length);
    if (base) rawCandidates.push(`${prefix}${base}`);
  }

  return Array.from(new Set(rawCandidates)).filter((candidate) => {
    const syntax = validateSlugSyntax(candidate, { minLength, maxLength });
    if (!syntax.valid) return false;
    return !matchesSlugWatchlist(syntax.normalized);
  });
}

async function filterAvailableSuggestions(
  candidates: string[],
  limit: number,
  db: Pick<Database, "select">
): Promise<string[]> {
  if (candidates.length === 0 || limit <= 0) return [];
  const now = new Date();

  const [reservedRows, profileRows, redirectRows] = await Promise.all([
    db
      .select({ slug: reservedSlugs.slug })
      .from(reservedSlugs)
      .where(inArray(reservedSlugs.slug, candidates)),
    db
      .select({ slug: profiles.slug })
      .from(profiles)
      .where(inArray(profiles.slug, candidates)),
    db
      .select({ oldSlug: slugRedirects.oldSlug })
      .from(slugRedirects)
      .where(and(inArray(slugRedirects.oldSlug, candidates), gt(slugRedirects.expiresAt, now))),
  ]);

  const occupied = new Set<string>([
    ...reservedRows.map((r) => r.slug.toLowerCase()),
    ...profileRows.map((r) => r.slug.toLowerCase()),
    ...redirectRows.map((r) => r.oldSlug.toLowerCase()),
  ]);

  return candidates.filter((c) => !occupied.has(c.toLowerCase())).slice(0, limit);
}

/**
 * Checks handle availability over the read replica (or primary fallback) and returns
 * non-PII availability metadata plus verified-available suggestions when taken/reserved.
 */
export async function checkPublicUsernameAvailability(
  rawHandle: string,
  options: { db?: Pick<Database, "select">; suggestionLimit?: number } = {}
): Promise<UsernameAvailabilityResponse> {
  const env = getEnv();
  const db = options.db ?? getReadDb();
  const suggestionLimit = options.suggestionLimit ?? env.TOOLS_USERNAME_SUGGESTION_LIMIT;
  const cleaned = rawHandle.trim().replace(/^@+/, "");
  const publicBase = env.PUBLIC_URL.replace(/\/$/, "");

  const result = await checkSlugAvailability(cleaned, { db });
  if (result.valid) {
    return {
      input: rawHandle,
      normalized: result.normalized,
      available: true,
      code: "AVAILABLE",
      message: `@${result.normalized} is available to claim right now.`,
      previewUrl: `${publicBase}/${encodeURIComponent(result.normalized)}`,
      claimPath: "/signup",
      suggestions: [],
    };
  }

  const normalized = cleaned.toLowerCase();
  const candidatePool = buildHandleCandidateList(
    cleaned,
    env.SLUG_MIN_LENGTH,
    env.SLUG_MAX_LENGTH
  ).filter((c) => c !== normalized);

  const suggestions = await filterAvailableSuggestions(candidatePool, suggestionLimit, db);

  return {
    input: rawHandle,
    normalized,
    available: false,
    code: result.code,
    message: result.message,
    previewUrl: null,
    claimPath: null,
    suggestions,
  };
}

const usernamePayloadSchema = z.object({
  handle: z.string().trim().min(1, "Enter a handle to check.").max(80),
});

export async function handlePublicUsernameCheckRequest(
  request: Request,
  options: {
    db?: Pick<Database, "select">;
    skipRateLimit?: boolean;
    cacheRedis?: Redis;
  } = {}
): Promise<Response> {
  const env = getEnv();
  const headers = { "Cache-Control": "private, no-store" };

  const bodyResult = await readBoundedTextBody(request, env.TOOLS_API_MAX_BODY_BYTES);
  if (!bodyResult.ok) {
    return NextResponse.json(
      {
        error:
          bodyResult.reason === "too_large"
            ? "Request body is too large."
            : "Could not read request body.",
      },
      { status: bodyResult.reason === "too_large" ? 413 : 400, headers }
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(bodyResult.text);
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400, headers });
  }

  const parsed = usernamePayloadSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Enter a handle to check." },
      { status: 400, headers }
    );
  }

  if (!options.skipRateLimit) {
    const clientIp = extractClientIp(request.headers);
    const ipHash = hashIpDaily(clientIp, env.BETTER_AUTH_SECRET);
    const rl = await checkRateLimit({
      namespace: "tools:username-check",
      identifier: ipHash,
      limit: env.RATE_LIMIT_TOOLS_USERNAME_MAX,
      windowSeconds: env.RATE_LIMIT_TOOLS_USERNAME_WINDOW_SECONDS,
      redis: options.cacheRedis,
    });
    if (!rl.allowed) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((rl.resetAt.getTime() - Date.now()) / 1000)
      );
      return NextResponse.json(
        { error: "Too many handle checks. Please wait a minute and try again." },
        {
          status: 429,
          headers: {
            ...headers,
            "Retry-After": String(retryAfterSeconds),
          },
        }
      );
    }
  }

  const data = await checkPublicUsernameAvailability(parsed.data.handle, {
    db: options.db,
  });

  return NextResponse.json(data, { status: 200, headers });
}
