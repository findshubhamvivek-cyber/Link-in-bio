import { randomInt } from "node:crypto";
import { and, count, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { DESIGN_TOKENS } from "@/config/design-tokens";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import {
  adminAuditLog,
  blocks,
  claimEmailCodes,
  oauthAccounts,
  profiles,
  promoGrants,
  prospectClaims,
  prospectOptOuts,
  templates,
  uploads,
  users,
  workspaces,
} from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { runWithClaimSignupBypass } from "@/lib/auth-context";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import { sendEmail } from "@/lib/email";
import {
  ensureProspectPoolWorkspace,
  generateOpaqueToken,
  hashClaimOtpCode,
  hashOpaqueToken,
  hashProspectSlug,
  hashProspectSourceUrl,
  safeHashEquals,
} from "@/lib/growth/prospect-pool";
import { logger } from "@/lib/logger";
import { getThemePresetById } from "@/lib/renderer/presets";
import {
  createDefaultTheme,
  migrateBlockData,
  type BlockData,
  type BlockType,
  type CustomStyles,
  type ThemeConfig,
} from "@/lib/schemas/bio";
import { createR2StorageAdapter, isStorageConfigured } from "@/lib/storage/s3";
import {
  extractBlockOutboundUrls,
  extractBlockTexts,
} from "@/lib/trust/block-urls";
import { evaluateContentRules } from "@/lib/trust/content-rules";
import { isDisposableEmail } from "@/lib/trust/disposable-email";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { checkSlugAvailability } from "@/lib/trust/slug";
import { verifyTurnstileToken } from "@/lib/trust/turnstile";
import { isUnsafeVerdict, scanOutboundUrl } from "@/lib/trust/web-risk";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";

const MS_PER_DAY = 86_400_000;
const MS_PER_MINUTE = 60_000;

export class ClaimServiceError extends Error {
  readonly code:
    | "RATE_LIMITED"
    | "TURNSTILE_FAILED"
    | "DISPOSABLE_EMAIL"
    | "OPTED_OUT"
    | "SLUG_UNAVAILABLE"
    | "UNSAFE_URL"
    | "INVALID_TOKEN"
    | "INVALID_CODE"
    | "CODE_LOCKED"
    | "LOGIN_REQUIRED"
    | "BAD_REQUEST";

  constructor(code: ClaimServiceError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export interface ProspectBlockInput {
  type: BlockType;
  layout?: string;
  title: string;
  url?: string | null;
  data: BlockData;
  customStyles?: CustomStyles | null;
}

export interface CreateProspectInput {
  adminId: string;
  slug: string;
  displayName: string;
  bio?: string;
  themePresetId?: string;
  theme?: ThemeConfig;
  templateSlug?: string;
  blocksInput?: ProspectBlockInput[];
  sourceUrl?: string | null;
  batchTag?: string;
  grantPlan?: "STARTER" | "PRO";
  grantDays?: number;
  db?: Database;
  now?: Date;
}

export async function createProspectPage(input: CreateProspectInput) {
  const env = getEnv();
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();

  const availability = await checkSlugAvailability(input.slug, { db });
  if (!availability.valid) {
    throw new ClaimServiceError("SLUG_UNAVAILABLE", availability.message);
  }
  const normalizedSlug = availability.normalized;

  // Check salted opt-out registry before creating prospect
  const slugHash = hashProspectSlug(normalizedSlug);
  const sourceHash = input.sourceUrl ? hashProspectSourceUrl(input.sourceUrl) : null;

  const optOutConditions = sourceHash
    ? or(
        eq(prospectOptOuts.slugHash, slugHash),
        eq(prospectOptOuts.sourceHash, sourceHash)
      )
    : eq(prospectOptOuts.slugHash, slugHash);

  const [optedOut] = await db
    .select({ id: prospectOptOuts.id })
    .from(prospectOptOuts)
    .where(optOutConditions)
    .limit(1);

  if (optedOut) {
    throw new ClaimServiceError(
      "OPTED_OUT",
      "This handle or source URL has previously opted out and cannot be seeded."
    );
  }

  let resolvedTheme =
    input.theme ??
    (input.themePresetId ? getThemePresetById(input.themePresetId) : null) ??
    createDefaultTheme();
  let resolvedBio = input.bio ?? "";
  let resolvedBlocks: ProspectBlockInput[] = input.blocksInput ?? [];

  if (input.templateSlug) {
    const [tpl] = await db
      .select()
      .from(templates)
      .where(and(eq(templates.slug, input.templateSlug), eq(templates.isActive, true)))
      .limit(1);
    if (!tpl) {
      throw new ClaimServiceError("BAD_REQUEST", "Selected niche template was not found.");
    }
    resolvedTheme =
      input.theme ??
      getThemePresetById(tpl.snapshot.themePresetId) ??
      createDefaultTheme();
    if (!resolvedBio) resolvedBio = tpl.snapshot.bio;
    if (resolvedBlocks.length === 0) {
      resolvedBlocks = tpl.snapshot.blocks.map((b) => ({
        type: b.type,
        layout: b.layout,
        title: b.title,
        url: b.url ?? null,
        data: migrateBlockData(b.type, b.data),
        customStyles: b.customStyles ?? null,
      }));
    }
  }

  // Scan ALL outbound URLs (including SOCIALS, ANNOUNCE, COUNTDOWN, CALENDAR, MEDIA) & content rules
  const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", db);
  const allOutboundUrls: string[] = [];
  const allTexts: string[] = [input.displayName, resolvedBio];
  for (const block of resolvedBlocks) {
    const blockUrls = extractBlockOutboundUrls(block.type, block.url, block.data);
    allOutboundUrls.push(...blockUrls);
    allTexts.push(...extractBlockTexts(block.type, block.title, block.data));
  }

  for (const candidateUrl of Array.from(new Set(allOutboundUrls))) {
    const scan = await scanOutboundUrl(candidateUrl, { db });
    if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
      throw new ClaimServiceError(
        "UNSAFE_URL",
        `Imported URL was flagged as unsafe (${scan.verdict}).`
      );
    }
  }

  const contentEval = evaluateContentRules({
    urls: allOutboundUrls,
    texts: allTexts,
  });
  if (enforceWebRisk && contentEval.flagged) {
    throw new ClaimServiceError(
      "UNSAFE_URL",
      `Imported content matched safety blocklist: ${contentEval.reasons[0] ?? "restricted content"}.`
    );
  }

  const poolWorkspace = await ensureProspectPoolWorkspace(db);
  const rawClaimToken = generateOpaqueToken();
  const rawPreviewToken = generateOpaqueToken();
  const grantPlan = input.grantPlan ?? "PRO";
  const grantDays = input.grantDays ?? env.PROSPECT_DEFAULT_GRANT_DAYS;
  const expiresAt = new Date(now.getTime() + env.PROSPECT_TTL_DAYS * MS_PER_DAY);

  const created = await db.transaction(async (tx) => {
    const [profile] = await tx
      .insert(profiles)
      .values({
        workspaceId: poolWorkspace.id,
        slug: normalizedSlug,
        displayName: input.displayName.trim(),
        bio: resolvedBio.trim(),
        theme: resolvedTheme,
        isNoindex: true,
      })
      .returning();

    for (let idx = 0; idx < resolvedBlocks.length; idx++) {
      const block = resolvedBlocks[idx];
      await tx.insert(blocks).values({
        profileId: profile.id,
        type: block.type,
        layout: block.layout ?? "button",
        title: block.title,
        url: block.url ?? null,
        data: migrateBlockData(block.type, block.data),
        customStyles: block.customStyles ?? null,
        orderKey: String(idx + 1).padStart(6, "0"),
      });
    }

    const [claim] = await tx
      .insert(prospectClaims)
      .values({
        claimTokenHash: hashOpaqueToken(rawClaimToken),
        previewTokenHash: hashOpaqueToken(rawPreviewToken),
        profileId: profile.id,
        prospectSlug: normalizedSlug,
        batchTag: (input.batchTag ?? "default").trim() || "default",
        grantPlan,
        grantDays,
        sourceUrl: input.sourceUrl?.trim() || null,
        createdByAdminId: input.adminId,
        status: "CREATED",
        expiresAt,
      })
      .returning();

    return { profile, claim };
  });

  const publicOrigin = env.PUBLIC_URL.replace(/\/$/, "");
  const appOrigin = env.APP_URL.replace(/\/$/, "");
  return {
    claimId: created.claim.id,
    profileId: created.profile.id,
    slug: created.profile.slug,
    batchTag: created.claim.batchTag,
    grantPlan,
    grantDays,
    expiresAt,
    previewToken: rawPreviewToken,
    claimToken: rawClaimToken,
    previewUrl: `${publicOrigin}/p/${rawPreviewToken}`,
    claimUrl: `${appOrigin}/claim/${rawClaimToken}`,
    removeUrl: `${appOrigin}/claim/${rawClaimToken}/remove`,
  };
}

export type ClaimTokenInspection =
  | {
      state: "LIVE";
      claimId: string;
      slug: string;
      displayName: string;
      bio: string;
      grantPlan: "STARTER" | "PRO";
      grantDays: number;
      expiresAt: Date;
    }
  | {
      state: "DEAD_END";
      reason: "INVALID" | "USED" | "EXPIRED" | "OPTED_OUT";
    };

export async function inspectClaimToken(
  rawToken: string,
  options: { db?: Database; now?: Date } = {}
): Promise<ClaimTokenInspection> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const tokenHash = hashOpaqueToken(rawToken);

  const [row] = await db
    .select({
      claim: prospectClaims,
      profile: profiles,
    })
    .from(prospectClaims)
    .leftJoin(profiles, eq(profiles.id, prospectClaims.profileId))
    .where(eq(prospectClaims.claimTokenHash, tokenHash))
    .limit(1);

  if (!row) {
    return { state: "DEAD_END", reason: "INVALID" };
  }

  if (row.claim.status === "CLAIMED") {
    return { state: "DEAD_END", reason: "USED" };
  }

  if (row.claim.status === "OPTED_OUT") {
    return { state: "DEAD_END", reason: "OPTED_OUT" };
  }

  if (
    row.claim.status === "EXPIRED_RECYCLED" ||
    row.claim.status === "REVERSED" ||
    row.claim.expiresAt <= now ||
    !row.profile
  ) {
    return { state: "DEAD_END", reason: "EXPIRED" };
  }

  return {
    state: "LIVE",
    claimId: row.claim.id,
    slug: row.profile.slug,
    displayName: row.profile.displayName,
    bio: row.profile.bio,
    grantPlan: row.claim.grantPlan,
    grantDays: row.claim.grantDays,
    expiresAt: row.claim.expiresAt,
  };
}

export interface SendClaimCodeInput {
  rawToken: string;
  email: string;
  authenticatedUserId?: string | null;
  clientIp: string;
  turnstileToken?: string;
  skipRateLimit?: boolean;
  db?: Database;
  now?: Date;
  onCodeGenerated?: (code: string) => void;
}

export type SendClaimCodeResult =
  | { status: "LOGIN_REQUIRED"; message: string }
  | { status: "CODE_SENT"; expiresAt: Date };

export async function sendClaimVerificationCode(
  input: SendClaimCodeInput
): Promise<SendClaimCodeResult> {
  const env = getEnv();
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();

  if (!input.skipRateLimit) {
    const rate = await checkRateLimit({
      namespace: "claim_ip",
      identifier: input.clientIp,
      limit: env.RATE_LIMIT_CLAIM_MAX,
      windowSeconds: env.RATE_LIMIT_CLAIM_WINDOW_SECONDS,
    });
    if (!rate.allowed) {
      throw new ClaimServiceError(
        "RATE_LIMITED",
        "Too many claim attempts from this IP. Please wait a minute and try again."
      );
    }
  }

  if (env.TURNSTILE_SECRET_KEY) {
    const turnstile = await verifyTurnstileToken({
      token: input.turnstileToken ?? "",
      remoteIp: input.clientIp,
    });
    if (!turnstile.success) {
      throw new ClaimServiceError(
        "TURNSTILE_FAILED",
        "Human verification failed. Please retry the challenge."
      );
    }
  }

  const normalizedEmail = input.email.trim().toLowerCase();
  if (!normalizedEmail || !normalizedEmail.includes("@")) {
    throw new ClaimServiceError("BAD_REQUEST", "Enter a valid email address.");
  }

  if (await isDisposableEmail(normalizedEmail, db)) {
    throw new ClaimServiceError(
      "DISPOSABLE_EMAIL",
      "Disposable email addresses are not permitted."
    );
  }

  const tokenHash = hashOpaqueToken(input.rawToken);
  const [claimRow] = await db
    .select({
      claim: prospectClaims,
      profileSlug: profiles.slug,
      profileName: profiles.displayName,
    })
    .from(prospectClaims)
    .innerJoin(profiles, eq(profiles.id, prospectClaims.profileId))
    .where(
      and(
        eq(prospectClaims.claimTokenHash, tokenHash),
        inArray(prospectClaims.status, ["CREATED", "PREVIEW_VIEWED"]),
        gt(prospectClaims.expiresAt, now)
      )
    )
    .limit(1);

  if (!claimRow) {
    throw new ClaimServiceError(
      "INVALID_TOKEN",
      "This claim link is no longer active or has expired."
    );
  }

  if (!input.skipRateLimit) {
    const emailRate = await checkRateLimit({
      namespace: "claim_email",
      identifier: `${claimRow.claim.id}:${normalizedEmail}`,
      limit: env.CLAIM_CODE_RESEND_MAX_PER_EMAIL,
      windowSeconds: env.CLAIM_CODE_RESEND_WINDOW_SECONDS,
    });
    if (!emailRate.allowed) {
      throw new ClaimServiceError(
        "RATE_LIMITED",
        "Too many verification codes sent to this email. Please wait before requesting another."
      );
    }
  }

  // §3.5 Row 2 & §3.6 Claim-hijack guard:
  // If an existing account matches this email, the caller MUST log in normally first.
  const [existingUser] = await db
    .select({
      id: users.id,
      twoFactorEnabled: users.twoFactorEnabled,
    })
    .from(users)
    .where(and(eq(users.email, normalizedEmail), isNull(users.deletedAt)))
    .limit(1);

  if (existingUser) {
    const accounts = await db
      .select({ providerId: oauthAccounts.providerId })
      .from(oauthAccounts)
      .where(eq(oauthAccounts.userId, existingUser.id));

    const hasAuthMethod =
      existingUser.twoFactorEnabled ||
      accounts.some((a) => a.providerId === "credential" || a.providerId === "google");

    if (input.authenticatedUserId !== existingUser.id && hasAuthMethod) {
      return {
        status: "LOGIN_REQUIRED",
        message:
          "An account with this email already exists. Sign in with your password or Google first to claim this page.",
      };
    }

    if (input.authenticatedUserId !== existingUser.id) {
      return {
        status: "LOGIN_REQUIRED",
        message: "Sign in to your existing account first to add this page.",
      };
    }
  }

  const code = String(randomInt(100_000, 1_000_000));
  const codeHash = hashClaimOtpCode(claimRow.claim.id, normalizedEmail, code);
  const expiresAt = new Date(now.getTime() + env.CLAIM_CODE_TTL_MINUTES * MS_PER_MINUTE);

  // Invalidate any previously issued unconsumed codes for this (claim, email) pair
  const insertedCode = await db.transaction(async (tx) => {
    await tx
      .update(claimEmailCodes)
      .set({ consumedAt: now })
      .where(
        and(
          eq(claimEmailCodes.claimId, claimRow.claim.id),
          eq(claimEmailCodes.email, normalizedEmail),
          isNull(claimEmailCodes.consumedAt)
        )
      );

    const [created] = await tx
      .insert(claimEmailCodes)
      .values({
        claimId: claimRow.claim.id,
        email: normalizedEmail,
        codeHash,
        maxAttempts: env.CLAIM_CODE_MAX_ATTEMPTS,
        expiresAt,
      })
      .returning({ id: claimEmailCodes.id });

    return created;
  });

  input.onCodeGenerated?.(code);

  const appName = env.APP_NAME;
  await sendEmail({
    to: normalizedEmail,
    subject: `Your ${appName} claim code: ${code}`,
    text: `Use verification code ${code} to claim @${claimRow.profileSlug} on ${appName}. This code expires in ${env.CLAIM_CODE_TTL_MINUTES} minutes.`,
    html: `<div style="font-family: ${DESIGN_TOKENS.fontSans}; color: ${DESIGN_TOKENS.ink}; max-width: 520px; margin: 0 auto; padding: 32px 24px;">
      <h1 style="font-size: 22px; font-weight: 700; margin: 0 0 12px;">Confirm your email to claim @${claimRow.profileSlug}</h1>
      <p style="font-size: 15px; line-height: 1.6; color: ${DESIGN_TOKENS.inkSecondary}; margin: 0 0 24px;">Enter this 6-digit code in ${appName} to transfer the page to your account. It expires in ${env.CLAIM_CODE_TTL_MINUTES} minutes.</p>
      <div style="font-size: 28px; font-weight: 700; letter-spacing: 0.2em; padding: 16px 20px; border-radius: 12px; background: ${DESIGN_TOKENS.surface}; border: 1px solid ${DESIGN_TOKENS.border}; text-align: center;">${code}</div>
    </div>`,
    idempotencyKey: `claim-otp:${insertedCode.id}`,
  });

  return { status: "CODE_SENT", expiresAt };
}

export interface CompleteClaimInput {
  rawToken: string;
  email: string;
  code: string;
  name?: string;
  password?: string;
  timezone?: string;
  authenticatedUserId?: string | null;
  clientIp: string;
  turnstileToken?: string;
  skipRateLimit?: boolean;
  db?: Database;
  now?: Date;
}

export type ClaimCompletionOutcome =
  | "CLAIMED_WITH_PROMO"
  | "ADDED_NO_GRANT"
  | "ADDED_TO_PAID"
  | "ADDED_TO_LITE"
  | "UPGRADE_REQUIRED";

export interface CompleteClaimResult {
  outcome: ClaimCompletionOutcome;
  message: string;
  slug: string;
  profileId: string;
  grantedUntil?: Date;
  showReactivationCta?: boolean;
  setCookies: string[];
}

/**
 * Verifies the 6-digit in-flow code and atomically completes every case in Plan v3 §3.5:
 * 1. New email -> create user + workspace, move profile, write promo grant -> PROMO
 * 2. Existing TRIALING user (logged in, no prior promo) -> move profile, write grant -> PROMO
 * 3. Existing user who already had a promo -> move profile (if within limit), no grant, notify admin
 * 4. Existing paid user -> move profile if within profile limit, else UPGRADE_REQUIRED (no grant)
 * 5. Existing LITE user -> move profile (if within limit), no grant, show reactivation CTA
 */
export async function completeClaimWithCode(
  input: CompleteClaimInput
): Promise<CompleteClaimResult> {
  const env = getEnv();
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();

  if (!input.skipRateLimit) {
    const rate = await checkRateLimit({
      namespace: "claim_ip",
      identifier: input.clientIp,
      limit: env.RATE_LIMIT_CLAIM_MAX,
      windowSeconds: env.RATE_LIMIT_CLAIM_WINDOW_SECONDS,
    });
    if (!rate.allowed) {
      throw new ClaimServiceError(
        "RATE_LIMITED",
        "Too many claim attempts from this IP. Please wait a minute and try again."
      );
    }
  }

  // Turnstile is strictly enforced on Step 1 (/api/claim/send-code); since Turnstile tokens
  // are single-use, Step 2 verifies a token only when explicitly provided.
  if (env.TURNSTILE_SECRET_KEY && input.turnstileToken) {
    const turnstile = await verifyTurnstileToken({
      token: input.turnstileToken,
      remoteIp: input.clientIp,
    });
    if (!turnstile.success) {
      throw new ClaimServiceError(
        "TURNSTILE_FAILED",
        "Human verification failed. Please retry the challenge."
      );
    }
  }

  const normalizedEmail = input.email.trim().toLowerCase();
  const trimmedCode = input.code.trim();
  const tokenHash = hashOpaqueToken(input.rawToken);

  // 1. Validate claim exists and is live
  const [initialClaim] = await db
    .select()
    .from(prospectClaims)
    .where(
      and(
        eq(prospectClaims.claimTokenHash, tokenHash),
        inArray(prospectClaims.status, ["CREATED", "PREVIEW_VIEWED"]),
        gt(prospectClaims.expiresAt, now)
      )
    )
    .limit(1);

  if (!initialClaim || !initialClaim.profileId) {
    throw new ClaimServiceError(
      "INVALID_TOKEN",
      "This claim link has already been used, removed, or expired."
    );
  }

  // 2. Verify latest unconsumed 6-digit email verification code with atomic attempt counter
  const [otpRow] = await db
    .select()
    .from(claimEmailCodes)
    .where(
      and(
        eq(claimEmailCodes.claimId, initialClaim.id),
        eq(claimEmailCodes.email, normalizedEmail),
        isNull(claimEmailCodes.consumedAt)
      )
    )
    .orderBy(desc(claimEmailCodes.createdAt))
    .limit(1);

  if (!otpRow || otpRow.expiresAt <= now) {
    throw new ClaimServiceError(
      "INVALID_CODE",
      "Verification code is missing or expired. Request a new 6-digit code."
    );
  }

  if (otpRow.attempts >= otpRow.maxAttempts) {
    throw new ClaimServiceError(
      "CODE_LOCKED",
      "Too many incorrect code attempts. Request a fresh 6-digit code."
    );
  }

  const expectedHash = hashClaimOtpCode(initialClaim.id, normalizedEmail, trimmedCode);
  if (!safeHashEquals(expectedHash, otpRow.codeHash)) {
    const incremented = await db.execute(sql`
      UPDATE claim_email_codes
      SET attempts = attempts + 1
      WHERE id = ${otpRow.id}
        AND consumed_at IS NULL
        AND attempts < max_attempts
      RETURNING attempts, max_attempts
    `);
    const rowAfter = incremented.rows[0] as
      | { attempts: number; max_attempts: number }
      | undefined;
    if (!rowAfter) {
      throw new ClaimServiceError(
        "CODE_LOCKED",
        "Too many incorrect code attempts. Request a fresh 6-digit code."
      );
    }
    throw new ClaimServiceError("INVALID_CODE", "That 6-digit code did not match.");
  }

  // 3. Resolve target user (existing logged-in user OR newly created user)
  let targetUserId: string;
  let newlyCreatedUserId: string | null = null;
  let setCookies: string[] = [];

  const [existingUser] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(eq(users.email, normalizedEmail), isNull(users.deletedAt)))
    .limit(1);

  if (existingUser) {
    if (!input.authenticatedUserId || input.authenticatedUserId !== existingUser.id) {
      throw new ClaimServiceError(
        "LOGIN_REQUIRED",
        "Sign in with your existing password or Google account first to claim this page."
      );
    }
    targetUserId = existingUser.id;
  } else {
    if (input.authenticatedUserId) {
      throw new ClaimServiceError(
        "BAD_REQUEST",
        "Use the email address of your signed-in account, or sign out to claim with a new email."
      );
    }
    const cleanName = input.name?.trim() ?? "";
    const password = input.password ?? "";
    if (!cleanName || password.length < env.AUTH_MIN_PASSWORD_LENGTH) {
      throw new ClaimServiceError(
        "BAD_REQUEST",
        `Provide your name and a password of at least ${env.AUTH_MIN_PASSWORD_LENGTH} characters.`
      );
    }

    const signUpResult = await runWithClaimSignupBypass(() =>
      getAuth().api.signUpEmail({
        body: {
          name: cleanName,
          email: normalizedEmail,
          password,
          timezone: input.timezone || "UTC",
        },
        returnHeaders: true,
      })
    );

    targetUserId = signUpResult.response.user.id;
    newlyCreatedUserId = targetUserId;
    const rawSetCookie = signUpResult.headers.getSetCookie?.() ?? [];
    setCookies = rawSetCookie;
  }

  // 4. Atomic claim transfer transaction with row locks on prospect_claims and workspaces.
  // If transfer fails after creating a brand-new user (e.g. concurrent claim race), clean up the new user.
  let txResult;
  try {
    txResult = await db.transaction(async (tx) => {
      const [lockedClaim] = await tx
        .select()
        .from(prospectClaims)
        .where(eq(prospectClaims.id, initialClaim.id))
        .for("update");

      if (
        !lockedClaim ||
        !lockedClaim.profileId ||
        (lockedClaim.status !== "CREATED" && lockedClaim.status !== "PREVIEW_VIEWED") ||
        lockedClaim.expiresAt <= now
      ) {
        throw new ClaimServiceError(
          "INVALID_TOKEN",
          "This claim link has already been used or expired."
        );
      }

      // Re-verify OTP is still unconsumed under lock
      const [lockedOtp] = await tx
        .select({ id: claimEmailCodes.id, consumedAt: claimEmailCodes.consumedAt })
        .from(claimEmailCodes)
        .where(eq(claimEmailCodes.id, otpRow.id))
        .for("update");

      if (!lockedOtp || lockedOtp.consumedAt) {
        throw new ClaimServiceError(
          "INVALID_CODE",
          "Verification code has already been used. Request a fresh 6-digit code."
        );
      }

      const [profile] = await tx
        .select()
        .from(profiles)
        .where(eq(profiles.id, lockedClaim.profileId))
        .limit(1);

      if (!profile) {
        throw new ClaimServiceError("INVALID_TOKEN", "Prospect profile is no longer available.");
      }

      const [workspace] = await tx
        .select()
        .from(workspaces)
        .where(eq(workspaces.ownerId, targetUserId))
        .for("update");

      if (!workspace) {
        throw new ClaimServiceError("BAD_REQUEST", "Could not locate claimant workspace.");
      }

      // Mark email verified because the 6-digit in-flow code was verified
      await tx
        .update(users)
        .set({ emailVerified: true, updatedAt: now })
        .where(eq(users.id, targetUserId));

      const [existingGrant] = await tx
        .select({ id: promoGrants.id })
        .from(promoGrants)
        .where(eq(promoGrants.workspaceId, workspace.id))
        .limit(1);

      const [profileCountRow] = await tx
        .select({ total: count() })
        .from(profiles)
        .where(eq(profiles.workspaceId, workspace.id));
      const currentProfileCount = Number(profileCountRow?.total ?? 0);

      const isPaidWorkspace =
        workspace.subscriptionStatus === "ACTIVE" ||
        workspace.subscriptionStatus === "ON_HOLD";
      const isLiteWorkspace =
        workspace.subscriptionStatus === "LITE" ||
        (!isWorkspaceFullAccess(workspace, now) &&
          workspace.subscriptionStatus !== "PROSPECT");

      // Enforce profileLimit for existing workspaces that will NOT receive a new promo upgrade
      if (isPaidWorkspace || isLiteWorkspace || existingGrant) {
        if (currentProfileCount >= workspace.profileLimit) {
          return {
            outcome: "UPGRADE_REQUIRED" as const,
            message: `Your plan includes ${workspace.profileLimit} profile(s). Upgrade to Pro to add @${profile.slug} to your account.`,
            slug: profile.slug,
            profileId: profile.id,
            profileMoved: false,
            notifyAdminNoGrant: false,
            claimId: lockedClaim.id,
            workspaceId: workspace.id,
          };
        }
      }

      // Helper to transfer profile & any referenced uploads (avatar, thumbnails, private files) atomically
      const transferProfile = async () => {
        const profileBlocks = await tx
          .select({
            thumbnailUploadId: blocks.thumbnailUploadId,
            fileUploadId: blocks.fileUploadId,
          })
          .from(blocks)
          .where(eq(blocks.profileId, profile.id));

        const uploadIds = Array.from(
          new Set(
            [
              profile.avatarUploadId,
              ...profileBlocks.map((b) => b.thumbnailUploadId),
              ...profileBlocks.map((b) => b.fileUploadId),
            ].filter((id): id is string => Boolean(id))
          )
        );

        if (uploadIds.length > 0) {
          await tx
            .update(uploads)
            .set({ workspaceId: workspace.id })
            .where(inArray(uploads.id, uploadIds));
        }

        await tx
          .update(profiles)
          .set({
            workspaceId: workspace.id,
            isNoindex: false,
            updatedAt: now,
          })
          .where(eq(profiles.id, profile.id));

        await tx
          .update(prospectClaims)
          .set({
            status: "CLAIMED",
            claimedByUserId: targetUserId,
            claimedWorkspaceId: workspace.id,
            claimedAt: now,
            updatedAt: now,
          })
          .where(eq(prospectClaims.id, lockedClaim.id));

        await tx
          .update(claimEmailCodes)
          .set({ verifiedAt: now, consumedAt: now })
          .where(eq(claimEmailCodes.id, otpRow.id));
      };

      // Row 4 (within paid limit): move profile, no grant
      if (isPaidWorkspace) {
        await transferProfile();
        return {
          outcome: "ADDED_TO_PAID" as const,
          message: "Page added to your account.",
          slug: profile.slug,
          profileId: profile.id,
          profileMoved: true,
          notifyAdminNoGrant: false,
          claimId: lockedClaim.id,
          workspaceId: workspace.id,
        };
      }

      // Row 5 (Existing user on Lite, within limit): move profile, no grant, show reactivation CTA
      if (isLiteWorkspace) {
        await transferProfile();
        return {
          outcome: "ADDED_TO_LITE" as const,
          message:
            "Page added to your account. Reactivate your plan to unlock your full theme and blocks.",
          slug: profile.slug,
          profileId: profile.id,
          showReactivationCta: true,
          profileMoved: true,
          notifyAdminNoGrant: false,
          claimId: lockedClaim.id,
          workspaceId: workspace.id,
        };
      }

      // Row 3 (Existing user who already had a promo): move profile, no grant, notify admin
      if (existingGrant) {
        await transferProfile();
        await tx.insert(adminAuditLog).values({
          adminId: lockedClaim.createdByAdminId,
          action: "claim.existing_promo_no_grant",
          targetType: "prospect_claim",
          targetId: lockedClaim.id,
          metadata: {
            slug: profile.slug,
            claimedByUserId: targetUserId,
            workspaceId: workspace.id,
          },
        });
        return {
          outcome: "ADDED_NO_GRANT" as const,
          message: "Page added to your account.",
          slug: profile.slug,
          profileId: profile.id,
          profileMoved: true,
          notifyAdminNoGrant: true,
          claimId: lockedClaim.id,
          workspaceId: workspace.id,
        };
      }

      // Row 1 (New email) & Row 2 (Existing TRIALING user, no prior promo):
      // Move profile, write promo_grants row, upgrade workspace to PROMO
      await transferProfile();

      const grantedUntil = new Date(now.getTime() + lockedClaim.grantDays * MS_PER_DAY);
      const nextProfileLimit = Math.max(
        workspace.profileLimit,
        lockedClaim.grantPlan === "PRO"
          ? env.DEFAULT_PRO_PROFILE_LIMIT
          : env.DEFAULT_STARTER_PROFILE_LIMIT
      );

      await tx.insert(promoGrants).values({
        workspaceId: workspace.id,
        source: "CLAIM",
        claimId: lockedClaim.id,
        userId: targetUserId,
        plan: lockedClaim.grantPlan,
        durationDays: lockedClaim.grantDays,
        grantedUntil,
      });

      await tx
        .update(workspaces)
        .set({
          plan: lockedClaim.grantPlan,
          subscriptionStatus: "PROMO",
          accessExpiresAt: grantedUntil,
          graceEndsAt: null,
          profileLimit: nextProfileLimit,
          updatedAt: now,
        })
        .where(eq(workspaces.id, workspace.id));

      return {
        outcome: "CLAIMED_WITH_PROMO" as const,
        message: `Page claimed and your ${lockedClaim.grantDays}-day ${lockedClaim.grantPlan} access is live.`,
        slug: profile.slug,
        profileId: profile.id,
        grantedUntil,
        profileMoved: true,
        notifyAdminNoGrant: false,
        claimId: lockedClaim.id,
        workspaceId: workspace.id,
      };
    });
  } catch (error) {
    if (newlyCreatedUserId) {
      await db
        .delete(users)
        .where(eq(users.id, newlyCreatedUserId))
        .catch((cleanupErr) => {
          logger.error(
            { err: cleanupErr, userId: newlyCreatedUserId },
            "Failed to roll back newly created claimant user after transfer error"
          );
        });
    }
    throw error;
  }

  if (txResult.profileMoved) {
    await markProfileDirty({ profileId: txResult.profileId, slug: txResult.slug });
  }

  if (txResult.notifyAdminNoGrant) {
    const alertTo = env.ADMIN_ALERT_EMAIL || env.LEGAL_SUPPORT_EMAIL;
    if (alertTo) {
      await sendEmail({
        to: alertTo,
        subject: `[${env.APP_NAME}] Claim completed without second promo grant (@${txResult.slug})`,
        text: `Prospect @${txResult.slug} (claim ${txResult.claimId}) was claimed by workspace ${txResult.workspaceId}, which already used its one-time promotional grant. The page was transferred without issuing a second promo grant.`,
        html: `<p>Prospect <strong>@${txResult.slug}</strong> (claim <code>${txResult.claimId}</code>) was claimed by workspace <code>${txResult.workspaceId}</code>, which already used its one-time promotional grant. The page was transferred without issuing a second promo grant.</p>`,
        idempotencyKey: `claim-no-grant:${txResult.claimId}`,
      }).catch((err) => {
        logger.warn({ err, claimId: txResult.claimId }, "Failed to send Row 3 admin alert email");
      });
    }
  }

  return {
    outcome: txResult.outcome,
    message: txResult.message,
    slug: txResult.slug,
    profileId: txResult.profileId,
    grantedUntil: txResult.grantedUntil,
    showReactivationCta: txResult.showReactivationCta,
    setCookies,
  };
}

/**
 * One-click removal (/claim/:token/remove):
 * Deletes the prospect profile and referenced uploads, frees the slug, marks OPTED_OUT,
 * and records salted opt-out hashes.
 */
export async function optOutAndRemoveProspect(input: {
  rawToken: string;
  clientIp: string;
  skipRateLimit?: boolean;
  db?: Database;
  now?: Date;
}) {
  const env = getEnv();
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();

  if (!input.skipRateLimit) {
    const rate = await checkRateLimit({
      namespace: "claim_ip",
      identifier: input.clientIp,
      limit: env.RATE_LIMIT_CLAIM_MAX,
      windowSeconds: env.RATE_LIMIT_CLAIM_WINDOW_SECONDS,
    });
    if (!rate.allowed) {
      throw new ClaimServiceError(
        "RATE_LIMITED",
        "Too many requests from this IP. Please wait a minute and try again."
      );
    }
  }

  const tokenHash = hashOpaqueToken(input.rawToken);

  const removed = await db.transaction(async (tx) => {
    const [claim] = await tx
      .select()
      .from(prospectClaims)
      .where(eq(prospectClaims.claimTokenHash, tokenHash))
      .for("update");

    if (!claim) {
      throw new ClaimServiceError("INVALID_TOKEN", "Removal link is invalid.");
    }

    if (claim.status === "CLAIMED") {
      throw new ClaimServiceError(
        "INVALID_TOKEN",
        "This page has already been claimed by an account owner."
      );
    }

    const slugHash = hashProspectSlug(claim.prospectSlug);
    const sourceHash = claim.sourceUrl ? hashProspectSourceUrl(claim.sourceUrl) : null;

    await tx
      .insert(prospectOptOuts)
      .values({
        slugHash,
        sourceHash,
        optedOutAt: now,
      })
      .onConflictDoNothing({ target: prospectOptOuts.slugHash });

    await tx
      .update(prospectClaims)
      .set({
        status: "OPTED_OUT",
        optedOutAt: now,
        updatedAt: now,
      })
      .where(eq(prospectClaims.id, claim.id));

    const r2Keys: string[] = [];
    if (claim.profileId) {
      const [profileRow] = await tx
        .select({ avatarUploadId: profiles.avatarUploadId })
        .from(profiles)
        .where(eq(profiles.id, claim.profileId))
        .limit(1);

      const blockRows = await tx
        .select({
          thumbnailUploadId: blocks.thumbnailUploadId,
          fileUploadId: blocks.fileUploadId,
        })
        .from(blocks)
        .where(eq(blocks.profileId, claim.profileId));

      const uploadIds = Array.from(
        new Set(
          [
            profileRow?.avatarUploadId,
            ...blockRows.map((b) => b.thumbnailUploadId),
            ...blockRows.map((b) => b.fileUploadId),
          ].filter((id): id is string => Boolean(id))
        )
      );

      await tx.delete(profiles).where(eq(profiles.id, claim.profileId));

      if (uploadIds.length > 0) {
        const deletedUploads = await tx
          .delete(uploads)
          .where(inArray(uploads.id, uploadIds))
          .returning({ r2Key: uploads.r2Key, variants: uploads.variants });
        for (const item of deletedUploads) {
          r2Keys.push(item.r2Key);
          for (const variant of Object.values(item.variants ?? {})) {
            if (variant?.r2Key) r2Keys.push(variant.r2Key);
          }
        }
      }
    }

    return {
      claimId: claim.id,
      profileId: claim.profileId,
      slug: claim.prospectSlug,
      r2Keys,
    };
  });

  if (removed.r2Keys.length > 0 && isStorageConfigured()) {
    const storage = createR2StorageAdapter();
    for (const key of Array.from(new Set(removed.r2Keys))) {
      await storage.deleteObject(key).catch((err) => {
        logger.warn({ err, key }, "Failed to delete opted-out prospect R2 object");
      });
    }
  }

  if (removed.profileId) {
    await markProfileDirty({ profileId: removed.profileId, slug: removed.slug });
  }

  return {
    claimId: removed.claimId,
    profileId: removed.profileId,
    slug: removed.slug,
  };
}
