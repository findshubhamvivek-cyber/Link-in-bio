import "dotenv/config";
import { Worker } from "bullmq";
import { getEnv } from "@/config/env";
import { closeDb } from "@/db";
import {
  ensureMonthlyAnalyticsPartitions,
  flushAnalyticsEventsBatch,
} from "@/lib/analytics/pipeline";
import {
  runEntitlementLifecycle,
  sweepPendingNotifications,
} from "@/lib/billing/lifecycle";
import { reconcileAllDodoSubscriptions } from "@/lib/billing/webhooks";
import { purgeExpiredTrashedBlocks } from "@/lib/blocks/trash-cleanup";
import { flushDirtyCacheTagsLoop } from "@/lib/cache/purge-batcher";
import { purgeExpiredDeletedAccounts } from "@/lib/compliance/hard-delete";
import { pollPendingCustomDomains } from "@/lib/domains/cloudflare-saas";
import { processEspSyncForSubmission } from "@/lib/esp/service";
import { processBulkProspectImportBatch } from "@/lib/growth/bulk-prospects";
import { recycleExpiredProspects } from "@/lib/growth/prospect-cleanup";
import {
  refreshExpiringInstagramTokens,
  syncAllEnabledInstagramConnections,
  syncInstagramProfile,
} from "@/lib/integrations/instagram";
import { logger } from "@/lib/logger";
import { runMaintenanceCleanup } from "@/lib/maintenance/cleanup";
import { closeRedis } from "@/lib/redis";
import {
  processSchedulePurgeJob,
  reconcileRecentlyTriggeredSchedules,
} from "@/lib/scheduling/schedule-purge";
import { rescanActiveShortLinks } from "@/lib/shortlinks/service";
import { runWeeklySafeBrowsingSelfCheck } from "@/lib/trust/safe-browsing-check";
import { processUploadedImage } from "./processors/image-processor";
import {
  enqueueNightlyBlockRescans,
  processLinkScanJob,
} from "./processors/link-scan-processor";
import {
  closeQueues,
  getAccountHardDeleteQueue,
  getAnalyticsFlushQueue,
  getAnalyticsPartitionsQueue,
  getBillingReconcileQueue,
  getBlockRescanQueue,
  getBlockTrashCleanupQueue,
  getBullConnectionConfig,
  getCachePurgeQueue,
  getDomainVerifyQueue,
  getEntitlementLifecycleQueue,
  getInstagramSyncQueue,
  getInstagramTokenRefreshQueue,
  getMaintenanceCleanupQueue,
  getProspectCleanupQueue,
  getReminderSweeperQueue,
  getSafeBrowsingCheckQueue,
  getScheduleReconcileQueue,
  getShortlinkRescanQueue,
  QUEUE_NAMES,
  type BulkProspectImportJobData,
  type EspSyncJobData,
  type ImageProcessingJobData,
  type InstagramSyncJobData,
  type LinkScanJobData,
  type ScheduledTriggerJobData,
  type SchedulePurgeJobData,
} from "./queues";

async function startWorker() {
  const env = getEnv();
  const connection = getBullConnectionConfig();

  // Ensure current + upcoming monthly raw analytics partitions exist immediately on boot
  await ensureMonthlyAnalyticsPartitions();

  const imageWorker = new Worker<ImageProcessingJobData>(
    QUEUE_NAMES.IMAGE_PROCESSING,
    async (job) => {
      logger.info({ jobId: job.id, uploadId: job.data.uploadId }, "Processing uploaded image");
      await processUploadedImage(job.data.uploadId);
    },
    { connection, concurrency: env.WORKER_IMAGE_CONCURRENCY }
  );

  const linkScanWorker = new Worker<LinkScanJobData>(
    QUEUE_NAMES.LINK_SCAN,
    async (job) => {
      logger.info({ jobId: job.id, blockId: job.data.blockId }, "Scanning block URL");
      await processLinkScanJob(job.data);
    },
    { connection, concurrency: env.WORKER_LINK_SCAN_CONCURRENCY }
  );

  const cachePurgeWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.CACHE_PURGE,
    async () => {
      await flushDirtyCacheTagsLoop();
    },
    { connection, concurrency: 1 }
  );

  const prospectCleanupWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.PROSPECT_CLEANUP,
    async () => {
      await recycleExpiredProspects();
    },
    { connection, concurrency: 1 }
  );

  const analyticsFlushWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.ANALYTICS_FLUSH,
    async () => {
      await flushAnalyticsEventsBatch();
    },
    { connection, concurrency: 1 }
  );

  const analyticsPartitionsWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.ANALYTICS_PARTITIONS,
    async () => {
      await ensureMonthlyAnalyticsPartitions();
    },
    { connection, concurrency: 1 }
  );

  const entitlementLifecycleWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.ENTITLEMENT_LIFECYCLE,
    async () => {
      await runEntitlementLifecycle();
    },
    { connection, concurrency: 1 }
  );

  const reminderSweeperWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.REMINDER_SWEEPER,
    async () => {
      await sweepPendingNotifications();
    },
    { connection, concurrency: 1 }
  );

  const billingReconcileWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.BILLING_RECONCILE,
    async () => {
      await reconcileAllDodoSubscriptions();
    },
    { connection, concurrency: 1 }
  );

  const accountHardDeleteWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.ACCOUNT_HARD_DELETE,
    async () => {
      await purgeExpiredDeletedAccounts();
    },
    { connection, concurrency: 1 }
  );

  const safeBrowsingWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.SAFE_BROWSING_CHECK,
    async () => {
      await runWeeklySafeBrowsingSelfCheck();
    },
    { connection, concurrency: 1 }
  );

  const blockTrashCleanupWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.BLOCK_TRASH_CLEANUP,
    async () => {
      await purgeExpiredTrashedBlocks();
    },
    { connection, concurrency: 1 }
  );

  const schedulePurgeWorker = new Worker<SchedulePurgeJobData>(
    QUEUE_NAMES.SCHEDULE_PURGE,
    async (job) => {
      await processSchedulePurgeJob(job.data);
    },
    { connection, concurrency: 2 }
  );

  const scheduleReconcileWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.SCHEDULE_RECONCILE,
    async () => {
      await reconcileRecentlyTriggeredSchedules();
    },
    { connection, concurrency: 1 }
  );

  const domainVerifyWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.DOMAIN_VERIFY,
    async () => {
      await pollPendingCustomDomains();
    },
    { connection, concurrency: 1 }
  );

  const shortlinkRescanWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.SHORTLINK_RESCAN,
    async () => {
      await rescanActiveShortLinks();
    },
    { connection, concurrency: 1 }
  );

  const bulkProspectImportWorker = new Worker<BulkProspectImportJobData>(
    QUEUE_NAMES.BULK_PROSPECT_IMPORT,
    async (job) => {
      logger.info(
        { jobId: job.id, batchId: job.data.batchId, rows: job.data.rows.length },
        "Processing bulk CSV prospect import batch"
      );
      await processBulkProspectImportBatch(job.data);
    },
    { connection, concurrency: 1 }
  );

  const instagramSyncWorker = new Worker<InstagramSyncJobData>(
    QUEUE_NAMES.INSTAGRAM_SYNC,
    async (job) => {
      if (job.data.profileId) {
        await syncInstagramProfile(job.data.profileId);
      } else {
        await syncAllEnabledInstagramConnections();
      }
    },
    { connection, concurrency: 2 }
  );

  const instagramTokenRefreshWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.INSTAGRAM_TOKEN_REFRESH,
    async () => {
      await refreshExpiringInstagramTokens();
    },
    { connection, concurrency: 1 }
  );

  const blockRescanWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.BLOCK_RESCAN,
    async () => {
      await enqueueNightlyBlockRescans();
    },
    { connection, concurrency: 1 }
  );

  const maintenanceCleanupWorker = new Worker<ScheduledTriggerJobData>(
    QUEUE_NAMES.MAINTENANCE_CLEANUP,
    async () => {
      await runMaintenanceCleanup();
    },
    { connection, concurrency: 1 }
  );

  const espSyncWorker = new Worker<EspSyncJobData>(
    QUEUE_NAMES.ESP_SYNC,
    async (job) => {
      const attempt = job.attemptsMade + 1;
      const maxAttempts = job.opts.attempts ?? env.ESP_DELIVERY_MAX_ATTEMPTS;
      await processEspSyncForSubmission(job.data.submissionId, {
        attempt,
        maxAttempts,
      });
    },
    { connection, concurrency: 4 }
  );

  await Promise.all([
    getCachePurgeQueue().upsertJobScheduler(
      "cloudflare-purge-batcher",
      { every: env.CF_PURGE_INTERVAL_SECONDS * 1000 },
      { name: "flush-dirty-tags", data: { trigger: "scheduled" } }
    ),
    getProspectCleanupQueue().upsertJobScheduler(
      "prospect-ttl-cleanup",
      { every: env.PROSPECT_CLEANUP_INTERVAL_SECONDS * 1000 },
      { name: "recycle-expired-prospects", data: { trigger: "scheduled" } }
    ),
    getAnalyticsFlushQueue().upsertJobScheduler(
      "analytics-batch-flush",
      { every: env.ANALYTICS_FLUSH_INTERVAL_SECONDS * 1000 },
      { name: "flush-analytics-events", data: { trigger: "scheduled" } }
    ),
    getAnalyticsPartitionsQueue().upsertJobScheduler(
      "analytics-partition-manager",
      { every: env.ANALYTICS_PARTITION_INTERVAL_SECONDS * 1000 },
      { name: "ensure-analytics-partitions", data: { trigger: "scheduled" } }
    ),
    getEntitlementLifecycleQueue().upsertJobScheduler(
      "entitlement-lifecycle-hourly",
      { every: env.ENTITLEMENT_LIFECYCLE_INTERVAL_SECONDS * 1000 },
      { name: "run-entitlement-lifecycle", data: { trigger: "scheduled" } }
    ),
    getReminderSweeperQueue().upsertJobScheduler(
      "reminder-outbox-sweeper",
      { every: env.REMINDER_RETRY_INTERVAL_SECONDS * 1000 },
      { name: "sweep-pending-reminders", data: { trigger: "scheduled" } }
    ),
    getBillingReconcileQueue().upsertJobScheduler(
      "dodo-billing-reconcile",
      { every: env.BILLING_RECONCILE_INTERVAL_SECONDS * 1000 },
      { name: "reconcile-dodo-subscriptions", data: { trigger: "scheduled" } }
    ),
    getAccountHardDeleteQueue().upsertJobScheduler(
      "account-hard-delete-daily",
      { every: env.ACCOUNT_HARD_DELETE_INTERVAL_SECONDS * 1000 },
      { name: "purge-deleted-accounts", data: { trigger: "scheduled" } }
    ),
    getSafeBrowsingCheckQueue().upsertJobScheduler(
      "safe-browsing-self-check-weekly",
      { every: env.SAFE_BROWSING_CHECK_INTERVAL_SECONDS * 1000 },
      { name: "check-own-domains", data: { trigger: "scheduled" } }
    ),
    getBlockTrashCleanupQueue().upsertJobScheduler(
      "block-trash-cleanup-daily",
      { every: env.BLOCK_TRASH_CLEANUP_INTERVAL_SECONDS * 1000 },
      { name: "purge-expired-trashed-blocks", data: { trigger: "scheduled" } }
    ),
    getScheduleReconcileQueue().upsertJobScheduler(
      "schedule-reconcile-sweep",
      { every: env.SCHEDULE_RECONCILE_INTERVAL_SECONDS * 1000 },
      { name: "reconcile-scheduled-blocks", data: { trigger: "scheduled" } }
    ),
    getDomainVerifyQueue().upsertJobScheduler(
      "custom-domain-verify-poll",
      { every: env.DOMAIN_VERIFY_POLL_INTERVAL_SECONDS * 1000 },
      { name: "poll-pending-domains", data: { trigger: "scheduled" } }
    ),
    getShortlinkRescanQueue().upsertJobScheduler(
      "shortlink-webrisk-rescan-daily",
      { every: env.SHORTLINK_RESCAN_INTERVAL_SECONDS * 1000 },
      { name: "rescan-active-shortlinks", data: { trigger: "scheduled" } }
    ),
    getInstagramSyncQueue().upsertJobScheduler(
      "instagram-business-sync-6h",
      { every: env.INSTAGRAM_SYNC_INTERVAL_SECONDS * 1000 },
      { name: "sync-instagram-connections", data: { trigger: "scheduled" } }
    ),
    getInstagramTokenRefreshQueue().upsertJobScheduler(
      "instagram-token-refresh-daily",
      { every: env.INSTAGRAM_TOKEN_REFRESH_INTERVAL_SECONDS * 1000 },
      { name: "refresh-expiring-instagram-tokens", data: { trigger: "scheduled" } }
    ),
    getBlockRescanQueue().upsertJobScheduler(
      "block-webrisk-rescan-nightly",
      { every: env.BLOCK_RESCAN_INTERVAL_SECONDS * 1000 },
      { name: "enqueue-nightly-block-rescans", data: { trigger: "scheduled" } }
    ),
    getMaintenanceCleanupQueue().upsertJobScheduler(
      "maintenance-cleanup-daily",
      { every: env.MAINTENANCE_CLEANUP_INTERVAL_SECONDS * 1000 },
      { name: "run-maintenance-cleanup", data: { trigger: "scheduled" } }
    ),
  ]);

  const allWorkers = [
    imageWorker,
    linkScanWorker,
    cachePurgeWorker,
    prospectCleanupWorker,
    analyticsFlushWorker,
    analyticsPartitionsWorker,
    entitlementLifecycleWorker,
    reminderSweeperWorker,
    billingReconcileWorker,
    accountHardDeleteWorker,
    safeBrowsingWorker,
    blockTrashCleanupWorker,
    schedulePurgeWorker,
    scheduleReconcileWorker,
    domainVerifyWorker,
    shortlinkRescanWorker,
    bulkProspectImportWorker,
    instagramSyncWorker,
    instagramTokenRefreshWorker,
    blockRescanWorker,
    maintenanceCleanupWorker,
    espSyncWorker,
  ];

  for (const worker of allWorkers) {
    worker.on("failed", (job, err) => {
      logger.error({ queue: worker.name, jobId: job?.id, err }, "Worker job failed");
    });
  }

  logger.info(
    {
      app: env.APP_NAME,
      workers: allWorkers.length,
      analyticsFlushIntervalSeconds: env.ANALYTICS_FLUSH_INTERVAL_SECONDS,
      entitlementIntervalSeconds: env.ENTITLEMENT_LIFECYCLE_INTERVAL_SECONDS,
      reminderRetryIntervalSeconds: env.REMINDER_RETRY_INTERVAL_SECONDS,
      billingReconcileIntervalSeconds: env.BILLING_RECONCILE_INTERVAL_SECONDS,
      scheduleReconcileIntervalSeconds: env.SCHEDULE_RECONCILE_INTERVAL_SECONDS,
      domainVerifyPollIntervalSeconds: env.DOMAIN_VERIFY_POLL_INTERVAL_SECONDS,
      shortlinkRescanIntervalSeconds: env.SHORTLINK_RESCAN_INTERVAL_SECONDS,
      instagramSyncIntervalSeconds: env.INSTAGRAM_SYNC_INTERVAL_SECONDS,
      instagramTokenRefreshIntervalSeconds: env.INSTAGRAM_TOKEN_REFRESH_INTERVAL_SECONDS,
      blockRescanIntervalSeconds: env.BLOCK_RESCAN_INTERVAL_SECONDS,
      maintenanceCleanupIntervalSeconds: env.MAINTENANCE_CLEANUP_INTERVAL_SECONDS,
    },
    "BullMQ worker started"
  );

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Shutting down BullMQ worker");
    await Promise.all(allWorkers.map((w) => w.close()));
    await closeQueues();
    await closeRedis();
    await closeDb();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

startWorker().catch((error) => {
  logger.fatal({ err: error }, "Worker failed to start");
  process.exit(1);
});
