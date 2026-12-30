import { eq } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import type { Database } from "@/db";
import { customDomains, profiles } from "@/db/schema";
import { markDomainDirty, markProfileDirty } from "@/lib/cache/purge-batcher";
import { invalidateCustomDomainCache } from "@/lib/domains/cloudflare-saas";
import rawPricingPlans from "../../../data/pricing-plans.json";

export type PlanTier = "STARTER" | "PRO";
export type BillingInterval = "MONTHLY" | "YEARLY";
export type BillingCurrency = "USD" | "INR";

const pricePointSchema = z.object({
  amount: z.number().positive(),
  display: z.string().min(1),
  periodLabel: z.string().min(1),
  effectiveMonthly: z.string().min(1).optional(),
  savingsLabel: z.string().min(1).optional(),
});

const currencyPricesSchema = z.object({
  monthly: pricePointSchema,
  yearly: pricePointSchema,
});

const pricingPlanSchema = z.object({
  tier: z.enum(["STARTER", "PRO"]),
  name: z.string().min(1),
  tagline: z.string().min(1),
  profileLimit: z.number().int().positive(),
  highlighted: z.boolean(),
  prices: z.object({
    USD: currencyPricesSchema,
    INR: currencyPricesSchema,
  }),
  features: z.array(z.string().min(1)).min(1),
});

export type PricingPlan = z.infer<typeof pricingPlanSchema>;

const PLANS: PricingPlan[] = z.array(pricingPlanSchema).min(1).parse(rawPricingPlans);

export function getProfileLimitForTier(tier: PlanTier): number {
  const env = getEnv();
  return tier === "PRO" ? env.DEFAULT_PRO_PROFILE_LIMIT : env.DEFAULT_STARTER_PROFILE_LIMIT;
}

export function getPricingPlans(): PricingPlan[] {
  return PLANS.map((plan) => ({
    ...plan,
    profileLimit: getProfileLimitForTier(plan.tier),
  }));
}

export function getDodoProductId(
  tier: PlanTier,
  interval: BillingInterval,
  currency: BillingCurrency
): string | null {
  const env = getEnv();
  const key = `DODO_PRODUCT_${tier}_${interval}_${currency}` as const;
  return env[key] ?? null;
}

export function getConfiguredProductMatrix(): Record<string, boolean> {
  const tiers: PlanTier[] = ["STARTER", "PRO"];
  const intervals: BillingInterval[] = ["MONTHLY", "YEARLY"];
  const currencies: BillingCurrency[] = ["USD", "INR"];
  const matrix: Record<string, boolean> = {};

  for (const tier of tiers) {
    for (const interval of intervals) {
      for (const currency of currencies) {
        matrix[`${tier}_${interval}_${currency}`] = Boolean(
          getDodoProductId(tier, interval, currency)
        );
      }
    }
  }

  return matrix;
}

export function resolvePlanFromProductId(
  productId: string | null | undefined
): { tier: PlanTier; interval: BillingInterval; currency: BillingCurrency } | null {
  if (!productId) return null;
  const tiers: PlanTier[] = ["STARTER", "PRO"];
  const intervals: BillingInterval[] = ["MONTHLY", "YEARLY"];
  const currencies: BillingCurrency[] = ["USD", "INR"];

  for (const tier of tiers) {
    for (const interval of intervals) {
      for (const currency of currencies) {
        if (getDodoProductId(tier, interval, currency) === productId) {
          return { tier, interval, currency };
        }
      }
    }
  }

  return null;
}

export type BillingEligibilityReason =
  | "READY_NOW"
  | "PAY_EARLY_WINDOW"
  | "OUTSIDE_PAY_EARLY_WINDOW"
  | "ALREADY_ACTIVE"
  | "PROSPECT_UNCLAIMED"
  | "DISPUTE_BLOCKED"
  | "USE_BILLING_PORTAL";

export interface BillingEligibility {
  canCheckout: boolean;
  reason: BillingEligibilityReason;
  trialPeriodDays: number;
  remainingFreeDays: number;
  payEarlyOpensAt: Date | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function computeBillingEligibility(
  workspace: {
    subscriptionStatus: "PROSPECT" | "TRIALING" | "PROMO" | "ACTIVE" | "ON_HOLD" | "LITE";
    accessExpiresAt: Date;
    graceEndsAt: Date | null;
    disputeFlaggedAt?: Date | null;
    dodoSubscriptionId?: string | null;
  },
  now: Date = new Date()
): BillingEligibility {
  const env = getEnv();

  if (workspace.subscriptionStatus === "PROSPECT") {
    return {
      canCheckout: false,
      reason: "PROSPECT_UNCLAIMED",
      trialPeriodDays: 0,
      remainingFreeDays: 0,
      payEarlyOpensAt: null,
    };
  }

  if (workspace.disputeFlaggedAt) {
    return {
      canCheckout: false,
      reason: "DISPUTE_BLOCKED",
      trialPeriodDays: 0,
      remainingFreeDays: 0,
      payEarlyOpensAt: null,
    };
  }

  if (workspace.subscriptionStatus === "ACTIVE") {
    return {
      canCheckout: false,
      reason: "ALREADY_ACTIVE",
      trialPeriodDays: 0,
      remainingFreeDays: 0,
      payEarlyOpensAt: null,
    };
  }

  if (workspace.subscriptionStatus === "ON_HOLD") {
    if (workspace.dodoSubscriptionId) {
      return {
        canCheckout: false,
        reason: "USE_BILLING_PORTAL",
        trialPeriodDays: 0,
        remainingFreeDays: 0,
        payEarlyOpensAt: null,
      };
    }
    return {
      canCheckout: true,
      reason: "READY_NOW",
      trialPeriodDays: 0,
      remainingFreeDays: 0,
      payEarlyOpensAt: null,
    };
  }

  if (workspace.subscriptionStatus === "LITE") {
    return {
      canCheckout: true,
      reason: "READY_NOW",
      trialPeriodDays: 0,
      remainingFreeDays: 0,
      payEarlyOpensAt: null,
    };
  }

  // TRIALING or PROMO
  const remainingMs = workspace.accessExpiresAt.getTime() - now.getTime();
  if (remainingMs <= 0) {
    return {
      canCheckout: true,
      reason: "READY_NOW",
      trialPeriodDays: 0,
      remainingFreeDays: 0,
      payEarlyOpensAt: null,
    };
  }

  const remainingFreeDays = Math.ceil(remainingMs / DAY_MS);
  const windowDays =
    workspace.subscriptionStatus === "PROMO"
      ? env.PAY_EARLY_PROMO_WINDOW_DAYS
      : env.PAY_EARLY_TRIAL_WINDOW_DAYS;

  if (remainingFreeDays <= windowDays) {
    return {
      canCheckout: true,
      reason: "PAY_EARLY_WINDOW",
      trialPeriodDays: Math.min(env.DODO_MAX_TRIAL_DAYS, remainingFreeDays),
      remainingFreeDays,
      payEarlyOpensAt: null,
    };
  }

  return {
    canCheckout: false,
    reason: "OUTSIDE_PAY_EARLY_WINDOW",
    trialPeriodDays: 0,
    remainingFreeDays,
    payEarlyOpensAt: new Date(workspace.accessExpiresAt.getTime() - windowDays * DAY_MS),
  };
}

export async function markWorkspaceProfilesDirty(
  db: Database,
  workspaceId: string
): Promise<number> {
  const [rows, domainRows] = await Promise.all([
    db
      .select({ id: profiles.id, slug: profiles.slug })
      .from(profiles)
      .where(eq(profiles.workspaceId, workspaceId)),
    db
      .select({ id: customDomains.id, hostname: customDomains.hostname })
      .from(customDomains)
      .where(eq(customDomains.workspaceId, workspaceId)),
  ]);

  await Promise.all([
    ...rows.map((row) =>
      markProfileDirty({
        profileId: row.id,
        slug: row.slug,
      })
    ),
    ...domainRows.map(async (domain) => {
      await invalidateCustomDomainCache(domain.hostname).catch(() => undefined);
      await markDomainDirty({ domainId: domain.id });
    }),
  ]);

  return rows.length;
}
