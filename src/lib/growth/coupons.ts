import { randomBytes } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { coupons, profiles, promoGrants, workspaces } from "@/db/schema";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import { escapeFormulaSafeCsvCell } from "@/lib/forms/csv";
import { checkRateLimit } from "@/lib/trust/rate-limit";

const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const MS_PER_DAY = 86_400_000;

export function normalizeCouponCode(rawCode: string): string {
  return rawCode.trim().toUpperCase().replace(/\s+/g, "");
}

function randomCrockfordSegment(length: number): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += CROCKFORD_ALPHABET[bytes[i] % CROCKFORD_ALPHABET.length];
  }
  return out;
}

export function generateCrockfordCouponCode(prefix?: string): string {
  const env = getEnv();
  const safePrefix = (prefix ?? env.COUPON_CODE_PREFIX)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8);
  return `${safePrefix || env.COUPON_CODE_PREFIX}-${randomCrockfordSegment(4)}-${randomCrockfordSegment(4)}`;
}

export interface GenerateCouponBatchInput {
  adminId: string;
  count: number;
  batchTag: string;
  planGranted: "STARTER" | "PRO";
  durationDays: number;
  maxRedemptions?: number;
  redeemBy?: Date | null;
  prefix?: string;
  db?: Database;
}

export async function generateCouponBatch(input: GenerateCouponBatchInput) {
  const db = input.db ?? getDb();
  const maxRedemptions = input.maxRedemptions ?? 1;
  const created: Array<typeof coupons.$inferSelect> = [];
  let guardAttempts = 0;
  const maxGuard = input.count * 4 + 20;

  while (created.length < input.count && guardAttempts < maxGuard) {
    const remaining = input.count - created.length;
    const candidateBatch = new Set<string>();
    while (candidateBatch.size < remaining) {
      candidateBatch.add(generateCrockfordCouponCode(input.prefix));
    }
    guardAttempts += remaining;

    const inserted = await db
      .insert(coupons)
      .values(
        Array.from(candidateBatch).map((code) => ({
          code,
          batchTag: input.batchTag.trim(),
          planGranted: input.planGranted,
          durationDays: input.durationDays,
          maxRedemptions,
          redeemBy: input.redeemBy ?? null,
          createdByAdminId: input.adminId,
        }))
      )
      .onConflictDoNothing({ target: coupons.code })
      .returning();

    created.push(...inserted);
  }

  return created;
}

export function formatCouponsCsv(rows: Array<typeof coupons.$inferSelect>): string {
  const header = [
    "code",
    "batch_tag",
    "plan_granted",
    "duration_days",
    "max_redemptions",
    "redeemed_count",
    "status",
    "redeem_by",
    "created_at",
  ].join(",");

  const body = rows.map((row) =>
    [
      escapeFormulaSafeCsvCell(row.code),
      escapeFormulaSafeCsvCell(row.batchTag),
      escapeFormulaSafeCsvCell(row.planGranted),
      escapeFormulaSafeCsvCell(row.durationDays),
      escapeFormulaSafeCsvCell(row.maxRedemptions),
      escapeFormulaSafeCsvCell(row.redeemedCount),
      escapeFormulaSafeCsvCell(row.status),
      escapeFormulaSafeCsvCell(row.redeemBy ? row.redeemBy.toISOString() : ""),
      escapeFormulaSafeCsvCell(row.createdAt.toISOString()),
    ].join(",")
  );

  return [header, ...body].join("\n");
}

export interface RedeemCouponInput {
  code: string;
  workspaceId: string;
  userId: string;
  clientIp: string;
  skipRateLimit?: boolean;
  db?: Database;
  now?: Date;
}

export interface RedeemCouponResult {
  couponId: string;
  code: string;
  plan: "STARTER" | "PRO";
  durationDays: number;
  grantedUntil: Date;
}

export class CouponRedeemError extends Error {
  readonly code: "RATE_LIMITED" | "ALREADY_GRANTED" | "ALREADY_PAID" | "INVALID_OR_USED";

  constructor(
    code: "RATE_LIMITED" | "ALREADY_GRANTED" | "ALREADY_PAID" | "INVALID_OR_USED",
    message: string
  ) {
    super(message);
    this.code = code;
  }
}

/**
 * Atomically redeems a standalone coupon for a workspace.
 * Enforces:
 * - Rate limit: 5 attempts / 15 min per IP and per user
 * - Paid subscription protection: active/on-hold paid workspaces cannot be downgraded/overwritten
 * - Anti-stacking: UNIQUE(workspace_id) on promo_grants
 * - Concurrency safety: single atomic conditional UPDATE ... RETURNING on coupons
 */
export async function redeemCouponForWorkspace(
  input: RedeemCouponInput
): Promise<RedeemCouponResult> {
  const env = getEnv();
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();
  const normalizedCode = normalizeCouponCode(input.code);

  if (!input.skipRateLimit) {
    const [ipRate, userRate] = await Promise.all([
      checkRateLimit({
        namespace: "coupon_ip",
        identifier: input.clientIp,
        limit: env.RATE_LIMIT_COUPON_MAX,
        windowSeconds: env.RATE_LIMIT_COUPON_WINDOW_SECONDS,
      }),
      checkRateLimit({
        namespace: "coupon_user",
        identifier: input.userId,
        limit: env.RATE_LIMIT_COUPON_MAX,
        windowSeconds: env.RATE_LIMIT_COUPON_WINDOW_SECONDS,
      }),
    ]);

    if (!ipRate.allowed || !userRate.allowed) {
      throw new CouponRedeemError(
        "RATE_LIMITED",
        "Too many coupon redemption attempts. Please wait 15 minutes before trying again."
      );
    }
  }

  if (!normalizedCode) {
    throw new CouponRedeemError("INVALID_OR_USED", "Enter a valid promo code.");
  }

  const txResult = await db.transaction(async (tx) => {
    // 1. Lock workspace row to serialize concurrent redemptions by the same workspace
    const [workspace] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, input.workspaceId))
      .for("update");

    if (!workspace) {
      throw new CouponRedeemError("INVALID_OR_USED", "Workspace not found.");
    }

    // 1b. Never let a promo coupon overwrite or downgrade an active/on-hold paid subscription
    if (
      workspace.subscriptionStatus === "ACTIVE" ||
      workspace.subscriptionStatus === "ON_HOLD"
    ) {
      throw new CouponRedeemError(
        "ALREADY_PAID",
        "Promo codes cannot be applied to a workspace with an active paid subscription."
      );
    }

    // 2. Anti-stacking check (enforced both in code and by UNIQUE(workspace_id))
    const [existingGrant] = await tx
      .select({ id: promoGrants.id })
      .from(promoGrants)
      .where(eq(promoGrants.workspaceId, workspace.id))
      .limit(1);

    if (existingGrant) {
      throw new CouponRedeemError(
        "ALREADY_GRANTED",
        "This workspace has already redeemed a promotional grant."
      );
    }

    // 3. Atomic conditional UPDATE on coupons — guarantees exactly 1 winner under concurrency
    const updatedRows = await tx.execute(sql`
      UPDATE coupons
      SET
        redeemed_count = redeemed_count + 1,
        status = CASE
          WHEN redeemed_count + 1 >= max_redemptions THEN 'REDEEMED'::coupon_status
          ELSE status
        END,
        updated_at = ${now}
      WHERE
        code = ${normalizedCode}
        AND status = 'AVAILABLE'::coupon_status
        AND redeemed_count < max_redemptions
        AND (redeem_by IS NULL OR redeem_by > ${now})
      RETURNING id, code, plan_granted, duration_days
    `);

    const redeemed = updatedRows.rows[0] as
      | {
          id: string;
          code: string;
          plan_granted: "STARTER" | "PRO";
          duration_days: number;
        }
      | undefined;

    if (!redeemed) {
      throw new CouponRedeemError(
        "INVALID_OR_USED",
        "This promo code is invalid, expired, or has already been redeemed."
      );
    }

    const grantedUntil = new Date(now.getTime() + redeemed.duration_days * MS_PER_DAY);
    const nextProfileLimit = Math.max(
      workspace.profileLimit,
      redeemed.plan_granted === "PRO"
        ? env.DEFAULT_PRO_PROFILE_LIMIT
        : env.DEFAULT_STARTER_PROFILE_LIMIT
    );

    // 4. Write promo_grants row (UNIQUE(workspace_id) enforces anti-stacking at DB level)
    await tx.insert(promoGrants).values({
      workspaceId: workspace.id,
      source: "COUPON",
      couponId: redeemed.id,
      userId: input.userId,
      plan: redeemed.plan_granted,
      durationDays: redeemed.duration_days,
      grantedUntil,
    });

    // 5. Upgrade workspace entitlement
    await tx
      .update(workspaces)
      .set({
        plan: redeemed.plan_granted,
        subscriptionStatus: "PROMO",
        accessExpiresAt: grantedUntil,
        graceEndsAt: null,
        profileLimit: nextProfileLimit,
        updatedAt: now,
      })
      .where(eq(workspaces.id, workspace.id));

    return {
      couponId: redeemed.id,
      code: redeemed.code,
      plan: redeemed.plan_granted,
      durationDays: redeemed.duration_days,
      grantedUntil,
    };
  });

  // Mark workspace profiles dirty so Lite -> Full upgrade reflects immediately at edge
  const wsProfiles = await db
    .select({ id: profiles.id, slug: profiles.slug })
    .from(profiles)
    .where(eq(profiles.workspaceId, input.workspaceId));

  for (const profile of wsProfiles) {
    await markProfileDirty({ profileId: profile.id, slug: profile.slug });
  }

  return txResult;
}

export async function listCouponsByBatch(options: {
  batchTag?: string;
  limit?: number;
  db?: Database;
}) {
  const db = options.db ?? getDb();
  const limit = options.limit ?? 200;
  if (options.batchTag && options.batchTag.trim().length > 0) {
    return db
      .select()
      .from(coupons)
      .where(and(eq(coupons.batchTag, options.batchTag.trim())))
      .orderBy(desc(coupons.createdAt))
      .limit(limit);
  }
  return db.select().from(coupons).orderBy(desc(coupons.createdAt)).limit(limit);
}
