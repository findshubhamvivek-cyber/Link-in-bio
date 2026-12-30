import { and, asc, desc, eq, gt, isNotNull } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { billingWebhookEvents, promoGrants, workspaces } from "@/db/schema";
import { sendEmail } from "@/lib/email";
import { logger } from "@/lib/logger";
import {
  fetchDodoSubscription,
  parseDodoSubscriptionPayload,
  type DodoSubscriptionSnapshot,
} from "./dodo";
import {
  getProfileLimitForTier,
  markWorkspaceProfilesDirty,
  resolvePlanFromProductId,
  type BillingCurrency,
  type BillingInterval,
  type PlanTier,
} from "./plans";

const DAY_MS = 24 * 60 * 60 * 1000;

export type DodoSubscriptionFetcher = (subscriptionId: string) => Promise<DodoSubscriptionSnapshot>;

let testSubscriptionFetcherOverride: DodoSubscriptionFetcher | null = null;

export function setDodoSubscriptionFetcherForTests(
  fetcher: DodoSubscriptionFetcher | null
): void {
  testSubscriptionFetcherOverride = fetcher;
}

export function getActiveDodoSubscriptionFetcher(
  explicit?: DodoSubscriptionFetcher
): DodoSubscriptionFetcher {
  return explicit ?? testSubscriptionFetcherOverride ?? ((id) => fetchDodoSubscription(id));
}

function parseTier(value: string | undefined): PlanTier | null {
  if (value === "STARTER" || value === "PRO") return value;
  return null;
}

function parseInterval(value: string | undefined): BillingInterval | null {
  if (value === "MONTHLY" || value === "YEARLY") return value;
  return null;
}

function parseCurrency(value: string | undefined | null): BillingCurrency | null {
  if (value === "USD" || value === "INR") return value;
  return null;
}

export interface ApplyLiveStateResult {
  workspaceId: string;
  previousStatus: string;
  nextStatus: string;
  purgedProfiles: number;
}

export async function applyLiveDodoSubscriptionState(input: {
  db: Database;
  workspaceId: string;
  snapshot: DodoSubscriptionSnapshot;
  now?: Date;
}): Promise<ApplyLiveStateResult | null> {
  const env = getEnv();
  const now = input.now ?? new Date();

  const [workspace] = await input.db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, input.workspaceId))
    .limit(1);

  if (!workspace) {
    return null;
  }

  const previousStatus = workspace.subscriptionStatus;

  // Never upgrade plan, profileLimit, or access window while payment is still pending (UPI/3DS incomplete)
  if (input.snapshot.status === "pending") {
    if (!workspace.dodoCustomerId && input.snapshot.customerId) {
      await input.db
        .update(workspaces)
        .set({
          dodoCustomerId: input.snapshot.customerId,
          updatedAt: now,
        })
        .where(eq(workspaces.id, workspace.id));
    }
    return {
      workspaceId: workspace.id,
      previousStatus,
      nextStatus: previousStatus,
      purgedProfiles: 0,
    };
  }

  const resolvedFromProduct = resolvePlanFromProductId(input.snapshot.productId);
  let resolvedTier: PlanTier =
    resolvedFromProduct?.tier ?? parseTier(input.snapshot.metadata.plan) ?? workspace.plan;
  const resolvedInterval =
    resolvedFromProduct?.interval ??
    parseInterval(input.snapshot.metadata.interval) ??
    workspace.billingInterval ??
    "MONTHLY";
  const resolvedCurrency =
    resolvedFromProduct?.currency ??
    parseCurrency(input.snapshot.metadata.currency) ??
    parseCurrency(input.snapshot.currency) ??
    workspace.billingCurrency ??
    "USD";

  let nextStatus = previousStatus;
  let nextAccessExpiresAt = workspace.accessExpiresAt;
  let nextGraceEndsAt = workspace.graceEndsAt;
  let nextDisputeFlaggedAt = workspace.disputeFlaggedAt;
  let nextSubscriptionId = input.snapshot.subscriptionId || workspace.dodoSubscriptionId;
  let shouldPurgeCache = workspace.plan !== resolvedTier;

  if (input.snapshot.status === "active") {
    const baseExpiry =
      input.snapshot.nextBillingDate ??
      input.snapshot.expiresAt ??
      new Date(now.getTime() + (resolvedInterval === "YEARLY" ? 365 : 30) * DAY_MS);

    nextStatus = "ACTIVE";
    nextAccessExpiresAt = new Date(
      baseExpiry.getTime() + env.DODO_RENEWAL_BUFFER_DAYS * DAY_MS
    );
    nextGraceEndsAt = null;
    nextDisputeFlaggedAt = null;

    if (
      previousStatus === "LITE" ||
      previousStatus === "ON_HOLD" ||
      previousStatus === "PROSPECT"
    ) {
      shouldPurgeCache = true;
    }
  } else if (input.snapshot.status === "on_hold" || input.snapshot.status === "failed") {
    nextStatus = "ON_HOLD";
    if (!workspace.graceEndsAt || previousStatus !== "ON_HOLD") {
      nextGraceEndsAt = new Date(now.getTime() + env.DODO_GRACE_PERIOD_DAYS * DAY_MS);
    }
  } else if (
    input.snapshot.status === "cancelled" ||
    input.snapshot.status === "expired" ||
    input.snapshot.status === "paused"
  ) {
    // Check if an active promo grant still entitles the workspace to free days (pay-early cancel protection)
    const [activeGrant] = await input.db
      .select({
        plan: promoGrants.plan,
        grantedUntil: promoGrants.grantedUntil,
      })
      .from(promoGrants)
      .where(
        and(
          eq(promoGrants.workspaceId, workspace.id),
          gt(promoGrants.grantedUntil, now)
        )
      )
      .orderBy(desc(promoGrants.grantedUntil))
      .limit(1);

    const paidThrough = input.snapshot.expiresAt ?? workspace.accessExpiresAt;

    if (activeGrant && (!paidThrough || activeGrant.grantedUntil > paidThrough)) {
      nextStatus = "PROMO";
      resolvedTier = activeGrant.plan;
      nextAccessExpiresAt = activeGrant.grantedUntil;
      nextGraceEndsAt = null;
      nextSubscriptionId = null;
      shouldPurgeCache = workspace.plan !== resolvedTier || previousStatus === "LITE";
    } else if (paidThrough && paidThrough > now) {
      // Honor remaining paid period; lifecycle job transitions to LITE at paidThrough
      nextAccessExpiresAt = paidThrough;
      nextGraceEndsAt = null;
    } else {
      nextStatus = "LITE";
      nextAccessExpiresAt = now;
      nextGraceEndsAt = null;
      if (previousStatus !== "LITE") {
        shouldPurgeCache = true;
      }
    }
  }

  await input.db
    .update(workspaces)
    .set({
      plan: resolvedTier,
      profileLimit: getProfileLimitForTier(resolvedTier),
      billingInterval: resolvedInterval,
      billingCurrency: resolvedCurrency,
      subscriptionStatus: nextStatus,
      accessExpiresAt: nextAccessExpiresAt,
      graceEndsAt: nextGraceEndsAt,
      dodoCustomerId: input.snapshot.customerId ?? workspace.dodoCustomerId,
      dodoSubscriptionId: nextSubscriptionId,
      disputeFlaggedAt: nextDisputeFlaggedAt,
      updatedAt: now,
    })
    .where(eq(workspaces.id, workspace.id));

  const purgedProfiles = shouldPurgeCache
    ? await markWorkspaceProfilesDirty(input.db, workspace.id)
    : 0;

  return {
    workspaceId: workspace.id,
    previousStatus,
    nextStatus,
    purgedProfiles,
  };
}

export async function flagWorkspaceDisputeToLite(input: {
  db: Database;
  workspaceId: string;
  now?: Date;
}): Promise<ApplyLiveStateResult | null> {
  const now = input.now ?? new Date();
  const [workspace] = await input.db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, input.workspaceId))
    .limit(1);

  if (!workspace) {
    return null;
  }

  await input.db
    .update(workspaces)
    .set({
      subscriptionStatus: "LITE",
      accessExpiresAt: now,
      graceEndsAt: null,
      disputeFlaggedAt: now,
      updatedAt: now,
    })
    .where(eq(workspaces.id, workspace.id));

  const purgedProfiles = await markWorkspaceProfilesDirty(input.db, workspace.id);

  return {
    workspaceId: workspace.id,
    previousStatus: workspace.subscriptionStatus,
    nextStatus: "LITE",
    purgedProfiles,
  };
}

async function downgradeWorkspaceRefundToLite(input: {
  db: Database;
  workspaceId: string;
  now: Date;
}): Promise<ApplyLiveStateResult | null> {
  const [workspace] = await input.db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, input.workspaceId))
    .limit(1);

  if (!workspace) {
    return null;
  }

  await input.db
    .update(workspaces)
    .set({
      subscriptionStatus: "LITE",
      accessExpiresAt: input.now,
      graceEndsAt: null,
      updatedAt: input.now,
    })
    .where(eq(workspaces.id, workspace.id));

  const purgedProfiles = await markWorkspaceProfilesDirty(input.db, workspace.id);

  return {
    workspaceId: workspace.id,
    previousStatus: workspace.subscriptionStatus,
    nextStatus: "LITE",
    purgedProfiles,
  };
}

async function resolveWorkspaceIdForWebhook(
  db: Database,
  data: Record<string, unknown>
): Promise<string | null> {
  const subscriptionId =
    typeof data.subscription_id === "string" && data.subscription_id.length > 0
      ? data.subscription_id
      : null;

  // Match bound subscription_id first so untrusted/stale metadata cannot hijack another workspace's subscription
  if (subscriptionId) {
    const [row] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.dodoSubscriptionId, subscriptionId))
      .limit(1);
    if (row) return row.id;
  }

  const customerObj =
    data.customer && typeof data.customer === "object"
      ? (data.customer as Record<string, unknown>)
      : null;
  const customerId =
    typeof data.customer_id === "string" && data.customer_id.length > 0
      ? data.customer_id
      : typeof customerObj?.customer_id === "string" && customerObj.customer_id.length > 0
        ? customerObj.customer_id
        : null;

  if (customerId) {
    const [row] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.dodoCustomerId, customerId))
      .limit(1);
    if (row) return row.id;
  }

  const metadata =
    data.metadata && typeof data.metadata === "object"
      ? (data.metadata as Record<string, unknown>)
      : null;

  if (typeof metadata?.workspace_id === "string" && metadata.workspace_id.length > 0) {
    const [row] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, metadata.workspace_id))
      .limit(1);
    if (row) return row.id;
  }

  return null;
}

export interface ProcessDodoWebhookResult {
  duplicate: boolean;
  handled: boolean;
  eventType: string;
  workspaceId: string | null;
  transition: ApplyLiveStateResult | null;
}

/**
 * Atomic, retry-safe, order-independent Dodo Payments webhook processor:
 * 1. Fast pre-checks `billing_webhook_events` for duplicates.
 * 2. Performs external live Dodo subscription fetch BEFORE claiming `webhookId`, so transient
 *    Dodo 5xx/timeouts allow retry without permanently losing the event.
 * 3. Atomically records `billing_webhook_events` (`ON CONFLICT DO NOTHING`) and applies workspace
 *    entitlement updates inside a single PostgreSQL transaction.
 */
export async function processDodoWebhookEvent(input: {
  db?: Database;
  webhookId: string;
  payload: Record<string, unknown>;
  now?: Date;
  fetchSubscription?: DodoSubscriptionFetcher;
}): Promise<ProcessDodoWebhookResult> {
  const env = getEnv();
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();
  const eventType =
    typeof input.payload.type === "string" ? input.payload.type.trim().toLowerCase() : "unknown";

  const [existingEvent] = await db
    .select({ id: billingWebhookEvents.id })
    .from(billingWebhookEvents)
    .where(eq(billingWebhookEvents.webhookId, input.webhookId))
    .limit(1);

  if (existingEvent) {
    return {
      duplicate: true,
      handled: false,
      eventType,
      workspaceId: null,
      transition: null,
    };
  }

  const data =
    input.payload.data && typeof input.payload.data === "object"
      ? (input.payload.data as Record<string, unknown>)
      : input.payload;

  const workspaceId = await resolveWorkspaceIdForWebhook(db, data);
  if (!workspaceId) {
    const inserted = await db
      .insert(billingWebhookEvents)
      .values({
        webhookId: input.webhookId,
        type: eventType,
        payload: input.payload,
        processedAt: now,
      })
      .onConflictDoNothing({ target: billingWebhookEvents.webhookId })
      .returning({ id: billingWebhookEvents.id });

    if (inserted.length === 0) {
      return {
        duplicate: true,
        handled: false,
        eventType,
        workspaceId: null,
        transition: null,
      };
    }

    logger.warn(
      { webhookId: input.webhookId, eventType },
      "Dodo webhook did not match any workspace"
    );
    return {
      duplicate: false,
      handled: false,
      eventType,
      workspaceId: null,
      transition: null,
    };
  }

  // 1. Chargeback / dispute events: immediately downgrade to LITE, set disputeFlaggedAt, and alert ops
  if (eventType.startsWith("dispute.")) {
    const txOutcome = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(billingWebhookEvents)
        .values({
          webhookId: input.webhookId,
          type: eventType,
          payload: input.payload,
          processedAt: now,
        })
        .onConflictDoNothing({ target: billingWebhookEvents.webhookId })
        .returning({ id: billingWebhookEvents.id });

      if (inserted.length === 0) {
        return { duplicate: true as const, transition: null };
      }

      const transition = await flagWorkspaceDisputeToLite({
        db: tx as unknown as Database,
        workspaceId,
        now,
      });
      return { duplicate: false as const, transition };
    });

    if (txOutcome.duplicate) {
      return {
        duplicate: true,
        handled: false,
        eventType,
        workspaceId,
        transition: null,
      };
    }

    logger.warn(
      { webhookId: input.webhookId, eventType, workspaceId },
      "Dispute webhook transitioned workspace to LITE"
    );

    if (env.ADMIN_ALERT_EMAIL) {
      void sendEmail({
        to: env.ADMIN_ALERT_EMAIL,
        subject: `[${env.APP_NAME} ALERT] Billing dispute (${eventType}) on workspace ${workspaceId}`,
        text: `Workspace ${workspaceId} received Dodo event ${eventType} (webhook ${input.webhookId}) and was moved to LITE with checkout locked pending review.`,
        html: `<p>Workspace <code>${workspaceId}</code> received Dodo event <code>${eventType}</code> (webhook <code>${input.webhookId}</code>) and was moved to LITE with checkout locked pending review.</p>`,
        idempotencyKey: `dispute-alert:${input.webhookId}`,
      }).catch((err) => logger.warn({ err, webhookId: input.webhookId }, "Failed sending dispute alert email"));
    }

    return {
      duplicate: false,
      handled: true,
      eventType,
      workspaceId,
      transition: txOutcome.transition,
    };
  }

  // 2. Refund events: never set disputeFlaggedAt or penalize refund.failed; reconcile live subscription state
  if (eventType.startsWith("refund.")) {
    if (eventType === "refund.failed" || eventType === "refund.pending") {
      const inserted = await db
        .insert(billingWebhookEvents)
        .values({
          webhookId: input.webhookId,
          type: eventType,
          payload: input.payload,
          processedAt: now,
        })
        .onConflictDoNothing({ target: billingWebhookEvents.webhookId })
        .returning({ id: billingWebhookEvents.id });

      return {
        duplicate: inserted.length === 0,
        handled: false,
        eventType,
        workspaceId,
        transition: null,
      };
    }

    const refundSubId =
      typeof data.subscription_id === "string" && data.subscription_id.length > 0
        ? data.subscription_id
        : null;
    const hasLiveFetcher = Boolean(
      input.fetchSubscription || testSubscriptionFetcherOverride || env.DODO_API_KEY
    );

    let refundSnapshot: DodoSubscriptionSnapshot | null = null;
    if (refundSubId && hasLiveFetcher) {
      const fetcher = getActiveDodoSubscriptionFetcher(input.fetchSubscription);
      refundSnapshot = await fetcher(refundSubId);
    }

    const txOutcome = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(billingWebhookEvents)
        .values({
          webhookId: input.webhookId,
          type: eventType,
          payload: input.payload,
          processedAt: now,
        })
        .onConflictDoNothing({ target: billingWebhookEvents.webhookId })
        .returning({ id: billingWebhookEvents.id });

      if (inserted.length === 0) {
        return { duplicate: true as const, transition: null };
      }

      const transition = refundSnapshot
        ? await applyLiveDodoSubscriptionState({
            db: tx as unknown as Database,
            workspaceId,
            snapshot: refundSnapshot,
            now,
          })
        : await downgradeWorkspaceRefundToLite({
            db: tx as unknown as Database,
            workspaceId,
            now,
          });
      return { duplicate: false as const, transition };
    });

    return {
      duplicate: txOutcome.duplicate,
      handled: !txOutcome.duplicate,
      eventType,
      workspaceId,
      transition: txOutcome.transition,
    };
  }

  // 3. Subscription / payment events: fetch authoritative live state BEFORE recording webhookId
  const subscriptionId =
    typeof data.subscription_id === "string" && data.subscription_id.length > 0
      ? data.subscription_id
      : null;

  let snapshot: DodoSubscriptionSnapshot | null = null;
  if (subscriptionId) {
    const hasLiveFetcher = Boolean(
      input.fetchSubscription || testSubscriptionFetcherOverride || env.DODO_API_KEY
    );
    if (hasLiveFetcher) {
      const fetcher = getActiveDodoSubscriptionFetcher(input.fetchSubscription);
      snapshot = await fetcher(subscriptionId);
    } else {
      logger.warn(
        { webhookId: input.webhookId, subscriptionId },
        "DODO_API_KEY unset; falling back to webhook payload snapshot"
      );
      snapshot = parseDodoSubscriptionPayload(data);
    }
  } else if (eventType.startsWith("subscription.")) {
    snapshot = parseDodoSubscriptionPayload(data);
  }

  const txOutcome = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(billingWebhookEvents)
      .values({
        webhookId: input.webhookId,
        type: eventType,
        payload: input.payload,
        processedAt: now,
      })
      .onConflictDoNothing({ target: billingWebhookEvents.webhookId })
      .returning({ id: billingWebhookEvents.id });

    if (inserted.length === 0) {
      return { duplicate: true as const, handled: false, transition: null };
    }

    if (!snapshot) {
      return { duplicate: false as const, handled: false, transition: null };
    }

    const transition = await applyLiveDodoSubscriptionState({
      db: tx as unknown as Database,
      workspaceId,
      snapshot,
      now,
    });
    return { duplicate: false as const, handled: true, transition };
  });

  if (txOutcome.duplicate) {
    return {
      duplicate: true,
      handled: false,
      eventType,
      workspaceId,
      transition: null,
    };
  }

  if (txOutcome.handled) {
    logger.info(
      {
        webhookId: input.webhookId,
        eventType,
        workspaceId,
        previousStatus: txOutcome.transition?.previousStatus,
        nextStatus: txOutcome.transition?.nextStatus,
      },
      "Processed Dodo billing webhook"
    );
  }

  return {
    duplicate: false,
    handled: txOutcome.handled,
    eventType,
    workspaceId,
    transition: txOutcome.transition,
  };
}

export async function reconcileAllDodoSubscriptions(
  options: {
    db?: Database;
    now?: Date;
    batchSize?: number;
    fetchSubscription?: DodoSubscriptionFetcher;
  } = {}
): Promise<{ checked: number; updated: number; errors: number }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? env.REMINDER_BATCH_SIZE;

  const hasLiveFetcher = Boolean(
    options.fetchSubscription || testSubscriptionFetcherOverride || env.DODO_API_KEY
  );
  if (!hasLiveFetcher) {
    return { checked: 0, updated: 0, errors: 0 };
  }

  const fetcher = getActiveDodoSubscriptionFetcher(options.fetchSubscription);
  let checked = 0;
  let updated = 0;
  let errors = 0;
  let lastId: string | null = null;

  while (true) {
    const batch = await db
      .select({
        id: workspaces.id,
        dodoSubscriptionId: workspaces.dodoSubscriptionId,
      })
      .from(workspaces)
      .where(
        lastId
          ? and(isNotNull(workspaces.dodoSubscriptionId), gt(workspaces.id, lastId))
          : isNotNull(workspaces.dodoSubscriptionId)
      )
      .orderBy(asc(workspaces.id))
      .limit(batchSize);

    if (batch.length === 0) {
      break;
    }

    for (const row of batch) {
      lastId = row.id;
      if (!row.dodoSubscriptionId) continue;
      checked += 1;
      try {
        const snapshot = await fetcher(row.dodoSubscriptionId);
        const transition = await applyLiveDodoSubscriptionState({
          db,
          workspaceId: row.id,
          snapshot,
          now,
        });
        if (transition && transition.previousStatus !== transition.nextStatus) {
          updated += 1;
        }
      } catch (error) {
        errors += 1;
        logger.error(
          { err: error, workspaceId: row.id, dodoSubscriptionId: row.dodoSubscriptionId },
          "Failed to reconcile Dodo subscription"
        );
      }
    }

    if (batch.length < batchSize) {
      break;
    }
  }

  if ((errors > 0 || updated > 0) && env.ADMIN_ALERT_EMAIL) {
    void sendEmail({
      to: env.ADMIN_ALERT_EMAIL,
      subject: `[${env.APP_NAME}] Nightly Dodo reconciliation summary (${updated} drifted, ${errors} errors)`,
      text: `Checked ${checked} Dodo subscriptions. Updated ${updated} drifted workspaces. Errors: ${errors}.`,
      html: `<p>Checked <strong>${checked}</strong> Dodo subscriptions. Updated <strong>${updated}</strong> drifted workspaces. Errors: <strong>${errors}</strong>.</p>`,
      idempotencyKey: `dodo-reconcile:${now.toISOString().slice(0, 10)}`,
    }).catch((err) => logger.warn({ err }, "Failed sending nightly reconciliation summary email"));
  }

  logger.info({ checked, updated, errors }, "Completed nightly Dodo billing reconciliation");
  return { checked, updated, errors };
}
