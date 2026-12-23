import { eq, isNotNull } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { billingWebhookEvents, workspaces } from "@/db/schema";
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

  const resolvedFromProduct = resolvePlanFromProductId(input.snapshot.productId);
  const resolvedTier =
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

  const previousStatus = workspace.subscriptionStatus;
  let nextStatus = previousStatus;
  let nextAccessExpiresAt = workspace.accessExpiresAt;
  let nextGraceEndsAt = workspace.graceEndsAt;
  let nextDisputeFlaggedAt = workspace.disputeFlaggedAt;
  let shouldPurgeCache = false;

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

    if (previousStatus === "LITE" || previousStatus === "ON_HOLD" || previousStatus === "PROSPECT") {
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
    const paidThrough = input.snapshot.expiresAt ?? workspace.accessExpiresAt;
    if (paidThrough && paidThrough > now) {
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
      dodoSubscriptionId: input.snapshot.subscriptionId || workspace.dodoSubscriptionId,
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

async function resolveWorkspaceIdForWebhook(
  db: Database,
  data: Record<string, unknown>
): Promise<string | null> {
  const metadata =
    data.metadata && typeof data.metadata === "object"
      ? (data.metadata as Record<string, unknown>)
      : null;

  if (typeof metadata?.workspace_id === "string" && metadata.workspace_id.length > 0) {
    return metadata.workspace_id;
  }

  const subscriptionId =
    typeof data.subscription_id === "string" ? data.subscription_id : null;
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
    typeof data.customer_id === "string"
      ? data.customer_id
      : typeof customerObj?.customer_id === "string"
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
 * Idempotent, order-independent Dodo Payments webhook processor:
 * 1. Inserts `webhook-id` into `billing_webhook_events` (ON CONFLICT DO NOTHING).
 * 2. On disputes/refunds, immediately transitions the workspace to LITE + flags `disputeFlaggedAt`.
 * 3. On subscription/payment events, fetches authoritative live state from Dodo API before updating DB.
 */
export async function processDodoWebhookEvent(input: {
  db?: Database;
  webhookId: string;
  payload: Record<string, unknown>;
  now?: Date;
  fetchSubscription?: DodoSubscriptionFetcher;
}): Promise<ProcessDodoWebhookResult> {
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();
  const eventType =
    typeof input.payload.type === "string" ? input.payload.type.trim().toLowerCase() : "unknown";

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

  const data =
    input.payload.data && typeof input.payload.data === "object"
      ? (input.payload.data as Record<string, unknown>)
      : input.payload;

  const workspaceId = await resolveWorkspaceIdForWebhook(db, data);
  if (!workspaceId) {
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

  if (eventType.startsWith("dispute.") || eventType.startsWith("refund.")) {
    const transition = await flagWorkspaceDisputeToLite({ db, workspaceId, now });
    logger.warn(
      { webhookId: input.webhookId, eventType, workspaceId },
      "Dispute/refund webhook transitioned workspace to LITE"
    );
    return {
      duplicate: false,
      handled: true,
      eventType,
      workspaceId,
      transition,
    };
  }

  const subscriptionId =
    typeof data.subscription_id === "string" ? data.subscription_id : null;

  let snapshot: DodoSubscriptionSnapshot | null = null;
  if (subscriptionId) {
    const env = getEnv();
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

  if (!snapshot) {
    return {
      duplicate: false,
      handled: false,
      eventType,
      workspaceId,
      transition: null,
    };
  }

  const transition = await applyLiveDodoSubscriptionState({
    db,
    workspaceId,
    snapshot,
    now,
  });

  logger.info(
    {
      webhookId: input.webhookId,
      eventType,
      workspaceId,
      previousStatus: transition?.previousStatus,
      nextStatus: transition?.nextStatus,
    },
    "Processed Dodo billing webhook"
  );

  return {
    duplicate: false,
    handled: true,
    eventType,
    workspaceId,
    transition,
  };
}

export async function reconcileAllDodoSubscriptions(
  options: {
    db?: Database;
    now?: Date;
    fetchSubscription?: DodoSubscriptionFetcher;
  } = {}
): Promise<{ checked: number; updated: number; errors: number }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const hasLiveFetcher = Boolean(
    options.fetchSubscription || testSubscriptionFetcherOverride || env.DODO_API_KEY
  );
  if (!hasLiveFetcher) {
    return { checked: 0, updated: 0, errors: 0 };
  }

  const subscribedWorkspaces = await db
    .select({
      id: workspaces.id,
      dodoSubscriptionId: workspaces.dodoSubscriptionId,
    })
    .from(workspaces)
    .where(isNotNull(workspaces.dodoSubscriptionId));

  const fetcher = getActiveDodoSubscriptionFetcher(options.fetchSubscription);
  let checked = 0;
  let updated = 0;
  let errors = 0;

  for (const row of subscribedWorkspaces) {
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

  logger.info({ checked, updated, errors }, "Completed nightly Dodo billing reconciliation");
  return { checked, updated, errors };
}
