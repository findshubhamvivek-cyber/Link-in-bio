import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { getEnv } from "@/config/env";
import {
  createDodoCheckoutSession,
  createDodoCustomerPortalSession,
} from "@/lib/billing/dodo";
import {
  computeBillingEligibility,
  getConfiguredProductMatrix,
  getDodoProductId,
  getPricingPlans,
} from "@/lib/billing/plans";
import { createTRPCRouter, protectedProcedure } from "../init";
import { isWorkspaceFullAccess } from "./workspace";

export const billingRouter = createTRPCRouter({
  summary: protectedProcedure.query(async ({ ctx }) => {
    const env = getEnv();
    const now = new Date();
    const eligibility = computeBillingEligibility(ctx.workspace, now);

    return {
      plans: getPricingPlans(),
      configuredProducts: getConfiguredProductMatrix(),
      billingConfigured: Boolean(env.DODO_API_KEY),
      accessMode: isWorkspaceFullAccess(ctx.workspace, now)
        ? ("FULL" as const)
        : ("LITE" as const),
      workspace: {
        id: ctx.workspace.id,
        plan: ctx.workspace.plan,
        subscriptionStatus: ctx.workspace.subscriptionStatus,
        billingInterval: ctx.workspace.billingInterval,
        billingCurrency: ctx.workspace.billingCurrency,
        accessExpiresAt: ctx.workspace.accessExpiresAt,
        graceEndsAt: ctx.workspace.graceEndsAt,
        dodoCustomerId: ctx.workspace.dodoCustomerId,
        dodoSubscriptionId: ctx.workspace.dodoSubscriptionId,
        disputeFlaggedAt: ctx.workspace.disputeFlaggedAt,
        profileLimit: ctx.workspace.profileLimit,
      },
      eligibility,
      reminderTargetHour: env.REMINDER_TARGET_LOCAL_HOUR,
      accountDeletionGraceDays: env.ACCOUNT_DELETION_GRACE_DAYS,
    };
  }),

  createCheckoutSession: protectedProcedure
    .input(
      z.object({
        tier: z.enum(["STARTER", "PRO"]),
        interval: z.enum(["MONTHLY", "YEARLY"]),
        currency: z.enum(["USD", "INR"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const env = getEnv();
      const now = new Date();
      const eligibility = computeBillingEligibility(ctx.workspace, now);

      if (!eligibility.canCheckout) {
        if (eligibility.reason === "DISPUTE_BLOCKED") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Checkout is locked while a billing dispute is under review. Please contact support to resolve.",
          });
        }
        if (eligibility.reason === "USE_BILLING_PORTAL") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "An existing subscription is on hold. Use Manage Subscription to update your payment method rather than starting a second subscription.",
          });
        }
        if (eligibility.reason === "ALREADY_ACTIVE") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Your subscription is already active. Use Manage Subscription to change plans or update billing.",
          });
        }
        if (eligibility.reason === "OUTSIDE_PAY_EARLY_WINDOW" && eligibility.payEarlyOpensAt) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Checkout opens on ${eligibility.payEarlyOpensAt.toISOString().slice(0, 10)} so your full free period stays intact.`,
          });
        }
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This workspace is not eligible for checkout right now.",
        });
      }

      const productId = getDodoProductId(input.tier, input.interval, input.currency);
      if (!productId || !env.DODO_API_KEY) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Billing checkout is not configured for this plan and currency yet. Contact support for help.",
        });
      }

      const returnUrl = `${env.APP_URL.replace(/\/$/, "")}/dashboard?tab=billing&checkout=success`;

      const session = await createDodoCheckoutSession({
        workspaceId: ctx.workspace.id,
        productId,
        tier: input.tier,
        interval: input.interval,
        currency: input.currency,
        customerEmail: ctx.user.email,
        customerName: ctx.user.name,
        customerId: ctx.workspace.dodoCustomerId,
        trialPeriodDays: eligibility.trialPeriodDays,
        returnUrl,
      });

      return {
        checkoutUrl: session.checkoutUrl,
        sessionId: session.sessionId,
        trialPeriodDays: eligibility.trialPeriodDays,
      };
    }),

  createPortalSession: protectedProcedure.mutation(async ({ ctx }) => {
    const env = getEnv();
    if (!env.DODO_API_KEY) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Billing portal is not configured yet.",
      });
    }
    if (!ctx.workspace.dodoCustomerId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "No active billing profile found yet. Start a subscription first.",
      });
    }

    const portal = await createDodoCustomerPortalSession(ctx.workspace.dodoCustomerId);
    return {
      portalUrl: portal.portalUrl,
    };
  }),
});
