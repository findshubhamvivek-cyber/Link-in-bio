import { and, asc, eq, gt, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import {
  analyticsHourlyRollups,
  profiles,
  subscriptionNotifications,
  users,
  workspaces,
} from "@/db/schema";
import { sendEmail } from "@/lib/email";
import { logger } from "@/lib/logger";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";
import { markWorkspaceProfilesDirty } from "./plans";
import {
  bypassesSendHourWindow,
  isMarketingMilestone,
  renderReminderEmail,
  type ReminderMilestone,
} from "./reminders";
import {
  applyLiveDodoSubscriptionState,
  getActiveDodoSubscriptionFetcher,
  type DodoSubscriptionFetcher,
} from "./webhooks";

const DAY_MS = 24 * 60 * 60 * 1000;

export function getLocalHourInTimezone(timezone: string, now: Date = new Date()): number {
  const tz = timezone?.trim() || "UTC";
  try {
    const formatted = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour: "2-digit",
      hour12: false,
    }).format(now);
    const parsed = Number.parseInt(formatted, 10);
    if (Number.isInteger(parsed)) {
      return parsed % 24;
    }
  } catch {
    // Fallback to UTC below
  }
  return now.getUTCHours();
}

export function isWithinUserSendWindow(
  timezone: string,
  now: Date = new Date(),
  targetHour?: number
): boolean {
  const hour = targetHour ?? getEnv().REMINDER_TARGET_LOCAL_HOUR;
  return getLocalHourInTimezone(timezone, now) >= hour;
}

export interface SelectedMilestone {
  milestone: ReminderMilestone;
  cycleEndDate: string;
}

/**
 * Latest-milestone-only rule (Plan v3 §5.4):
 * Computes all crossed milestones for the workspace's current state and returns ONLY
 * the most recent crossed milestone so outages never trigger burst catch-up emails.
 */
export function selectLatestCrossedMilestone(
  workspace: {
    subscriptionStatus: "PROSPECT" | "TRIALING" | "PROMO" | "ACTIVE" | "ON_HOLD" | "LITE";
    billingInterval: "MONTHLY" | "YEARLY" | null;
    accessExpiresAt: Date;
    graceEndsAt: Date | null;
  },
  now: Date = new Date()
): SelectedMilestone | null {
  const env = getEnv();
  const cycleEndDate = (
    workspace.subscriptionStatus === "ON_HOLD"
      ? (workspace.graceEndsAt ?? workspace.accessExpiresAt)
      : workspace.accessExpiresAt
  )
    .toISOString()
    .slice(0, 10);

  if (workspace.subscriptionStatus === "PROMO") {
    const daysRemaining = (workspace.accessExpiresAt.getTime() - now.getTime()) / DAY_MS;
    if (daysRemaining <= 0) return null;

    const thresholds: Array<{ days: number; milestone: ReminderMilestone }> = [
      { days: 30, milestone: "PROMO_T30" },
      { days: 14, milestone: "PROMO_T14" },
      { days: 7, milestone: "PROMO_T7" },
      { days: 3, milestone: "PROMO_T3" },
      { days: 1, milestone: "PROMO_T1" },
    ];
    let latest: ReminderMilestone | null = null;
    for (const item of thresholds) {
      if (daysRemaining <= item.days) {
        latest = item.milestone;
      }
    }
    return latest ? { milestone: latest, cycleEndDate } : null;
  }

  if (workspace.subscriptionStatus === "TRIALING") {
    const daysRemaining = (workspace.accessExpiresAt.getTime() - now.getTime()) / DAY_MS;
    if (daysRemaining <= 0) return null;

    const thresholds: Array<{ days: number; milestone: ReminderMilestone }> = [
      { days: 7, milestone: "TRIAL_T7" },
      { days: 3, milestone: "TRIAL_T3" },
      { days: 1, milestone: "TRIAL_T1" },
    ];
    let latest: ReminderMilestone | null = null;
    for (const item of thresholds) {
      if (daysRemaining <= item.days) {
        latest = item.milestone;
      }
    }
    return latest ? { milestone: latest, cycleEndDate } : null;
  }

  if (workspace.subscriptionStatus === "ACTIVE") {
    if (workspace.billingInterval !== "YEARLY") {
      return null;
    }
    const daysRemaining = (workspace.accessExpiresAt.getTime() - now.getTime()) / DAY_MS;
    if (daysRemaining > 0 && daysRemaining <= 7) {
      return { milestone: "ACTIVE_ANNUAL_T7", cycleEndDate };
    }
    return null;
  }

  if (workspace.subscriptionStatus === "ON_HOLD") {
    const graceEnd = workspace.graceEndsAt ?? workspace.accessExpiresAt;
    const graceStart = new Date(
      graceEnd.getTime() - env.DODO_GRACE_PERIOD_DAYS * DAY_MS
    );
    const daysElapsed = (now.getTime() - graceStart.getTime()) / DAY_MS;
    const hoursUntilEnd = (graceEnd.getTime() - now.getTime()) / (60 * 60 * 1000);

    let latest: ReminderMilestone = "ON_HOLD_D0";
    if (daysElapsed >= 2) {
      latest = "ON_HOLD_D2";
    }
    if (daysElapsed >= 3 || hoursUntilEnd <= 24) {
      latest = "ON_HOLD_D3";
    }
    return { milestone: latest, cycleEndDate };
  }

  if (workspace.subscriptionStatus === "LITE") {
    const daysSinceLite = (now.getTime() - workspace.accessExpiresAt.getTime()) / DAY_MS;
    if (daysSinceLite < 0) return null;
    let latest: ReminderMilestone = "LITE_T0";
    if (daysSinceLite >= 7) {
      latest = "LITE_WINBACK_T7";
    }
    if (daysSinceLite >= 30) {
      latest = "LITE_WINBACK_T30";
    }
    return { milestone: latest, cycleEndDate };
  }

  return null;
}

async function getWorkspaceMonthlyViews(
  db: Database,
  workspaceId: string,
  now: Date
): Promise<number> {
  const profileRows = await db
    .select({ id: profiles.id })
    .from(profiles)
    .where(eq(profiles.workspaceId, workspaceId));

  if (profileRows.length === 0) return 0;

  const since = new Date(now.getTime() - 30 * DAY_MS);
  const [row] = await db
    .select({
      total: sql<number>`coalesce(sum(${analyticsHourlyRollups.count}), 0)`,
    })
    .from(analyticsHourlyRollups)
    .where(
      and(
        inArray(
          analyticsHourlyRollups.profileId,
          profileRows.map((p) => p.id)
        ),
        eq(analyticsHourlyRollups.eventType, "VIEW"),
        gte(analyticsHourlyRollups.bucketHour, since)
      )
    );

  return Number(row?.total ?? 0);
}

async function deliverNotificationRow(input: {
  db: Database;
  notificationId: string;
  attempts: number;
  milestone: ReminderMilestone;
  workspace: {
    id: string;
    accessExpiresAt: Date;
    graceEndsAt: Date | null;
  };
  owner: {
    id: string;
    email: string;
    name: string;
    timezone: string;
    emailBouncedAt: Date | null;
    marketingUnsubscribedAt: Date | null;
  };
  now: Date;
  sendEmailFn: typeof sendEmail;
}): Promise<"SENT" | "SKIPPED" | "PENDING" | "FAILED"> {
  const env = getEnv();

  if (
    input.owner.emailBouncedAt ||
    (isMarketingMilestone(input.milestone) && input.owner.marketingUnsubscribedAt)
  ) {
    await input.db
      .update(subscriptionNotifications)
      .set({
        status: "SKIPPED",
        lastError: input.owner.emailBouncedAt
          ? "Suppressed: recipient bounced or complained"
          : "Suppressed: recipient unsubscribed from win-back emails",
        updatedAt: input.now,
      })
      .where(eq(subscriptionNotifications.id, input.notificationId));
    return "SKIPPED";
  }

  const needsTrafficStats =
    input.milestone === "PROMO_T30" ||
    input.milestone === "LITE_WINBACK_T7" ||
    input.milestone === "LITE_WINBACK_T30";
  const monthlyViews = needsTrafficStats
    ? await getWorkspaceMonthlyViews(input.db, input.workspace.id, input.now)
    : 0;

  const rendered = renderReminderEmail({
    milestone: input.milestone,
    userId: input.owner.id,
    userName: input.owner.name,
    timezone: input.owner.timezone,
    accessExpiresAt: input.workspace.accessExpiresAt,
    graceEndsAt: input.workspace.graceEndsAt,
    monthlyViews,
  });

  const nextAttempts = input.attempts + 1;

  try {
    const result = await input.sendEmailFn({
      to: input.owner.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      idempotencyKey: input.notificationId,
      headers: rendered.headers,
    });

    if (result.skipped) {
      await input.db
        .update(subscriptionNotifications)
        .set({
          status: "SKIPPED",
          attempts: nextAttempts,
          lastError: "Email provider not configured",
          updatedAt: input.now,
        })
        .where(eq(subscriptionNotifications.id, input.notificationId));
      return "SKIPPED";
    }

    await input.db
      .update(subscriptionNotifications)
      .set({
        status: "SENT",
        attempts: nextAttempts,
        providerMessageId: result.providerMessageId,
        lastError: null,
        sentAt: input.now,
        updatedAt: input.now,
      })
      .where(eq(subscriptionNotifications.id, input.notificationId));
    return "SENT";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failed = nextAttempts >= env.REMINDER_MAX_ATTEMPTS;

    await input.db
      .update(subscriptionNotifications)
      .set({
        status: failed ? "FAILED" : "PENDING",
        attempts: nextAttempts,
        lastError: message.slice(0, 500),
        updatedAt: input.now,
      })
      .where(eq(subscriptionNotifications.id, input.notificationId));

    if (failed) {
      logger.error(
        {
          notificationId: input.notificationId,
          workspaceId: input.workspace.id,
          milestone: input.milestone,
          attempts: nextAttempts,
          err: error,
        },
        "ALERT: Reminder notification exceeded max attempts and moved to FAILED"
      );
      if (env.ADMIN_ALERT_EMAIL) {
        void input
          .sendEmailFn({
            to: env.ADMIN_ALERT_EMAIL,
            subject: `[${env.APP_NAME} ALERT] Reminder email permanently failed (${input.milestone})`,
            text: `Notification ${input.notificationId} for workspace ${input.workspace.id} (${input.milestone}) failed after ${nextAttempts} attempts: ${message.slice(0, 300)}`,
            html: `<p>Notification <code>${input.notificationId}</code> for workspace <code>${input.workspace.id}</code> (<code>${input.milestone}</code>) failed after ${nextAttempts} attempts.</p>`,
            idempotencyKey: `reminder-failed-alert:${input.notificationId}`,
          })
          .catch(() => undefined);
      }
    }

    return failed ? "FAILED" : "PENDING";
  }
}

export interface LifecycleRunResult {
  scanned: number;
  transitionedToLite: number;
  preventedByLiveDodoCheck: number;
  sent: number;
  skipped: number;
  pendingRetry: number;
  failed: number;
}

export async function runEntitlementLifecycle(
  options: {
    db?: Database;
    now?: Date;
    batchSize?: number;
    ignoreSendWindow?: boolean;
    fetchSubscription?: DodoSubscriptionFetcher;
    sendEmailFn?: typeof sendEmail;
  } = {}
): Promise<LifecycleRunResult> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? env.REMINDER_BATCH_SIZE;
  const sendEmailFn = options.sendEmailFn ?? sendEmail;
  const hasLiveDodoFetcher = Boolean(options.fetchSubscription || env.DODO_API_KEY);
  const fetchSubscription = getActiveDodoSubscriptionFetcher(options.fetchSubscription);

  const result: LifecycleRunResult = {
    scanned: 0,
    transitionedToLite: 0,
    preventedByLiveDodoCheck: 0,
    sent: 0,
    skipped: 0,
    pendingRetry: 0,
    failed: 0,
  };

  let lastWorkspaceId: string | null = null;

  while (true) {
    const batch = await db
      .select({
        workspace: workspaces,
        owner: {
          id: users.id,
          email: users.email,
          name: users.name,
          timezone: users.timezone,
          emailBouncedAt: users.emailBouncedAt,
          marketingUnsubscribedAt: users.marketingUnsubscribedAt,
        },
      })
      .from(workspaces)
      .innerJoin(users, eq(users.id, workspaces.ownerId))
      .where(
        lastWorkspaceId
          ? and(
              ne(workspaces.subscriptionStatus, "PROSPECT"),
              isNull(users.deletedAt),
              gt(workspaces.id, lastWorkspaceId)
            )
          : and(ne(workspaces.subscriptionStatus, "PROSPECT"), isNull(users.deletedAt))
      )
      .orderBy(asc(workspaces.id))
      .limit(batchSize);

    if (batch.length === 0) {
      break;
    }

    for (const row of batch) {
      lastWorkspaceId = row.workspace.id;
      result.scanned += 1;
      let ws = row.workspace;

      // 1. Live Dodo check BEFORE moving any expired workspace with a Dodo subscription to LITE
      if (ws.subscriptionStatus !== "LITE" && !isWorkspaceFullAccess(ws, now)) {
        let preventLiteDowngrade = false;

        if (ws.dodoSubscriptionId && hasLiveDodoFetcher) {
          try {
            const liveSnapshot = await fetchSubscription(ws.dodoSubscriptionId);
            await applyLiveDodoSubscriptionState({
              db,
              workspaceId: ws.id,
              snapshot: liveSnapshot,
              now,
            });
            const [refreshed] = await db
              .select()
              .from(workspaces)
              .where(eq(workspaces.id, ws.id))
              .limit(1);
            if (refreshed) {
              ws = refreshed;
              if (isWorkspaceFullAccess(ws, now)) {
                preventLiteDowngrade = true;
                result.preventedByLiveDodoCheck += 1;
              }
            }
          } catch (error) {
            // Fail-safe: never downgrade a paying subscriber if Dodo API is transiently unreachable
            preventLiteDowngrade = true;
            logger.error(
              { err: error, workspaceId: ws.id, dodoSubscriptionId: ws.dodoSubscriptionId },
              "Skipping Lite transition because live Dodo subscription check failed"
            );
          }
        }

        if (!preventLiteDowngrade && ws.subscriptionStatus !== "LITE") {
          const [updatedWs] = await db
            .update(workspaces)
            .set({
              subscriptionStatus: "LITE",
              graceEndsAt: null,
              updatedAt: now,
            })
            .where(eq(workspaces.id, ws.id))
            .returning();

          if (updatedWs) {
            ws = updatedWs;
          }
          await markWorkspaceProfilesDirty(db, ws.id);
          result.transitionedToLite += 1;
        }
      }

      // 2. Latest-milestone-only outbox evaluation
      const selected = selectLatestCrossedMilestone(ws, now);
      if (!selected) {
        continue;
      }

      if (
        !options.ignoreSendWindow &&
        !bypassesSendHourWindow(selected.milestone) &&
        !isWithinUserSendWindow(row.owner.timezone, now)
      ) {
        continue;
      }

      // Suppress bounced / unsubscribed users before inserting outbox row
      if (row.owner.emailBouncedAt) {
        result.skipped += 1;
        continue;
      }
      if (isMarketingMilestone(selected.milestone) && row.owner.marketingUnsubscribedAt) {
        result.skipped += 1;
        continue;
      }

      const [notification] = await db
        .insert(subscriptionNotifications)
        .values({
          workspaceId: ws.id,
          cycleEndDate: selected.cycleEndDate,
          milestone: selected.milestone,
          status: "PENDING",
          attempts: 0,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({
          target: [
            subscriptionNotifications.workspaceId,
            subscriptionNotifications.cycleEndDate,
            subscriptionNotifications.milestone,
          ],
        })
        .returning();

      if (!notification) {
        // Already queued or sent for this (workspace_id, cycle_end_date, milestone)
        continue;
      }

      const outcome = await deliverNotificationRow({
        db,
        notificationId: notification.id,
        attempts: notification.attempts,
        milestone: selected.milestone,
        workspace: ws,
        owner: row.owner,
        now,
        sendEmailFn,
      });

      if (outcome === "SENT") result.sent += 1;
      else if (outcome === "SKIPPED") result.skipped += 1;
      else if (outcome === "FAILED") result.failed += 1;
      else result.pendingRetry += 1;
    }

    if (batch.length < batchSize) {
      break;
    }
  }

  logger.info(result, "Entitlement lifecycle run finished");
  return result;
}

export async function sweepPendingNotifications(
  options: {
    db?: Database;
    now?: Date;
    retryAgeMinutes?: number;
    sendEmailFn?: typeof sendEmail;
  } = {}
): Promise<{ checked: number; sent: number; skipped: number; pending: number; failed: number }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const retryAgeMinutes = options.retryAgeMinutes ?? env.REMINDER_RETRY_AGE_MINUTES;
  const sendEmailFn = options.sendEmailFn ?? sendEmail;
  const cutoff = new Date(now.getTime() - retryAgeMinutes * 60 * 1000);

  const staleRows = await db
    .select({
      notification: subscriptionNotifications,
      workspace: workspaces,
      owner: {
        id: users.id,
        email: users.email,
        name: users.name,
        timezone: users.timezone,
        emailBouncedAt: users.emailBouncedAt,
        marketingUnsubscribedAt: users.marketingUnsubscribedAt,
      },
    })
    .from(subscriptionNotifications)
    .innerJoin(workspaces, eq(workspaces.id, subscriptionNotifications.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(
      and(
        eq(subscriptionNotifications.status, "PENDING"),
        lte(subscriptionNotifications.updatedAt, cutoff),
        isNull(users.deletedAt)
      )
    )
    .limit(env.REMINDER_BATCH_SIZE);

  let sent = 0;
  let skipped = 0;
  let pending = 0;
  let failed = 0;

  for (const row of staleRows) {
    const outcome = await deliverNotificationRow({
      db,
      notificationId: row.notification.id,
      attempts: row.notification.attempts,
      milestone: row.notification.milestone as ReminderMilestone,
      workspace: row.workspace,
      owner: row.owner,
      now,
      sendEmailFn,
    });

    if (outcome === "SENT") sent += 1;
    else if (outcome === "SKIPPED") skipped += 1;
    else if (outcome === "FAILED") failed += 1;
    else pending += 1;
  }

  const summary = { checked: staleRows.length, sent, skipped, pending, failed };
  if (staleRows.length > 0) {
    logger.info(summary, "Pending reminder notification retry sweep finished");
  }
  return summary;
}
