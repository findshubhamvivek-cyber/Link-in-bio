import { and, eq, gt, ne } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { buildAsciiSlugRegex, type SlugBounds } from "@/config/slug-policy";
import { getDb, type Database } from "@/db";
import { profiles, reservedSlugs, slugRedirects } from "@/db/schema";

const NON_ASCII_REGEX = /[^\x20-\x7E]/;

export type SlugValidationResult =
  | { valid: true; normalized: string }
  | {
      valid: false;
      code:
        | "INVALID_FORMAT"
        | "HOMOGLYPH_REJECTED"
        | "RESERVED"
        | "TAKEN"
        | "REDIRECT_LOCKED";
      message: string;
    };

export function normalizeSlug(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateSlugSyntax(
  raw: string,
  bounds?: SlugBounds
): SlugValidationResult {
  const trimmed = raw.trim();
  if (NON_ASCII_REGEX.test(trimmed)) {
    return {
      valid: false,
      code: "HOMOGLYPH_REJECTED",
      message:
        "Handle must contain only standard ASCII letters, numbers, hyphens, or underscores.",
    };
  }

  const env = getEnv();
  const effectiveBounds = bounds ?? {
    minLength: env.SLUG_MIN_LENGTH,
    maxLength: env.SLUG_MAX_LENGTH,
  };
  const regex = buildAsciiSlugRegex(effectiveBounds);

  const normalized = trimmed.toLowerCase();
  if (!regex.test(normalized)) {
    return {
      valid: false,
      code: "INVALID_FORMAT",
      message: `Handle must be ${effectiveBounds.minLength} to ${effectiveBounds.maxLength} characters using lowercase letters, numbers, hyphens, or underscores, and start/end with a letter or number.`,
    };
  }

  return { valid: true, normalized };
}

export async function checkSlugAvailability(
  rawSlug: string,
  options: { excludeProfileId?: string; db?: Database } = {}
): Promise<SlugValidationResult> {
  const syntax = validateSlugSyntax(rawSlug);
  if (!syntax.valid) {
    return syntax;
  }

  const db = options.db ?? getDb();
  const normalized = syntax.normalized;

  const [reserved] = await db
    .select({ slug: reservedSlugs.slug })
    .from(reservedSlugs)
    .where(eq(reservedSlugs.slug, normalized))
    .limit(1);

  if (reserved) {
    return {
      valid: false,
      code: "RESERVED",
      message: "This handle is reserved and cannot be claimed.",
    };
  }

  const profileWhere = options.excludeProfileId
    ? and(eq(profiles.slug, normalized), ne(profiles.id, options.excludeProfileId))
    : eq(profiles.slug, normalized);

  const [existingProfile] = await db
    .select({ id: profiles.id })
    .from(profiles)
    .where(profileWhere)
    .limit(1);

  if (existingProfile) {
    return {
      valid: false,
      code: "TAKEN",
      message: "This handle is already taken.",
    };
  }

  const [activeRedirect] = await db
    .select({ profileId: slugRedirects.profileId })
    .from(slugRedirects)
    .where(
      and(eq(slugRedirects.oldSlug, normalized), gt(slugRedirects.expiresAt, new Date()))
    )
    .limit(1);

  if (activeRedirect && activeRedirect.profileId !== options.excludeProfileId) {
    return {
      valid: false,
      code: "REDIRECT_LOCKED",
      message: "This handle is temporarily held by a recent redirect.",
    };
  }

  return { valid: true, normalized };
}
