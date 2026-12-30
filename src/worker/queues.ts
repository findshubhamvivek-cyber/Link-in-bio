import { Queue } from "bullmq";
import { getEnv } from "@/config/env";

export const QUEUE_NAMES = {
  IMAGE_PROCESSING: "image-processing",
  LINK_SCAN: "link-scan",
  CACHE_PURGE: "cache-purge",
  PROSPECT_CLEANUP: "prospect-cleanup",
  ANALYTICS_FLUSH: "analytics-flush",
  ANALYTICS_PARTITIONS: "analytics-partitions",
  ENTITLEMENT_LIFECYCLE: "entitlement-lifecycle",
  REMINDER_SWEEPER: "reminder-sweeper",
  BILLING_RECONCILE: "billing-reconcile",
  ACCOUNT_HARD_DELETE: "account-hard-delete",
  SAFE_BROWSING_CHECK: "safe-browsing-check",
  BLOCK_TRASH_CLEANUP: "block-trash-cleanup",
  SCHEDULE_PURGE: "schedule-purge",
  SCHEDULE_RECONCILE: "schedule-reconcile",
  DOMAIN_VERIFY: "domain-verify",
  SHORTLINK_RESCAN: "shortlink-rescan",
  BULK_PROSPECT_IMPORT: "bulk-prospect-import",
  INSTAGRAM_SYNC: "instagram-sync",
  INSTAGRAM_TOKEN_REFRESH: "instagram-token-refresh",
  BLOCK_RESCAN: "block-rescan",
  MAINTENANCE_CLEANUP: "maintenance-cleanup",
  ESP_SYNC: "esp-sync",
} as const;

export interface ImageProcessingJobData {
  uploadId: string;
}

export interface LinkScanJobData {
  blockId: string;
  url: string;
}

export interface SchedulePurgeJobData {
  profileId: string;
  slug: string;
  blockId: string;
  edge: "publish" | "unpublish";
}

export interface BulkProspectImportJobData {
  batchId: string;
  adminId: string;
  rows: Array<{
    rowNumber: number;
    slug: string;
    sourceUrl: string | null;
    displayName: string | null;
    bio: string | null;
    themePresetId: string | null;
    templateSlug: string | null;
  }>;
}

export interface ScheduledTriggerJobData {
  trigger: "scheduled" | "manual";
}

export interface InstagramSyncJobData {
  trigger: "scheduled" | "manual";
  profileId?: string;
}

export interface EspSyncJobData {
  submissionId: string;
}

export type CachePurgeJobData = ScheduledTriggerJobData;
export type ProspectCleanupJobData = ScheduledTriggerJobData;

export function getBullConnectionConfig() {
  const env = getEnv();
  return {
    url: env.REDIS_QUEUE_URL,
    maxRetriesPerRequest: null,
  };
}

function getDefaultQueueJobOptions() {
  const env = getEnv();
  return {
    attempts: env.QUEUE_DEFAULT_ATTEMPTS,
    backoff: { type: "exponential" as const, delay: env.QUEUE_BACKOFF_MS },
    removeOnComplete: env.QUEUE_KEEP_COMPLETED,
    removeOnFail: env.QUEUE_KEEP_FAILED,
  };
}

function getScheduledQueueJobOptions(attempts = 1) {
  return {
    attempts,
    removeOnComplete: 100,
    removeOnFail: 200,
  };
}

const queues = new Map<string, Queue>();

function getOrCreateQueue<T>(
  name: string,
  jobOptions: ReturnType<typeof getDefaultQueueJobOptions> | ReturnType<typeof getScheduledQueueJobOptions>
): Queue<T> {
  const existing = queues.get(name);
  if (existing) {
    return existing as Queue<T>;
  }
  const created = new Queue<T>(name, {
    connection: getBullConnectionConfig(),
    defaultJobOptions: jobOptions,
  });
  queues.set(name, created);
  return created;
}

export function getImageProcessingQueue(): Queue<ImageProcessingJobData> {
  return getOrCreateQueue<ImageProcessingJobData>(
    QUEUE_NAMES.IMAGE_PROCESSING,
    getDefaultQueueJobOptions()
  );
}

export function getLinkScanQueue(): Queue<LinkScanJobData> {
  return getOrCreateQueue<LinkScanJobData>(
    QUEUE_NAMES.LINK_SCAN,
    getDefaultQueueJobOptions()
  );
}

export function getCachePurgeQueue(): Queue<CachePurgeJobData> {
  return getOrCreateQueue<CachePurgeJobData>(
    QUEUE_NAMES.CACHE_PURGE,
    getScheduledQueueJobOptions(1)
  );
}

export function getProspectCleanupQueue(): Queue<ProspectCleanupJobData> {
  return getOrCreateQueue<ProspectCleanupJobData>(
    QUEUE_NAMES.PROSPECT_CLEANUP,
    getScheduledQueueJobOptions(2)
  );
}

export function getAnalyticsFlushQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.ANALYTICS_FLUSH,
    getScheduledQueueJobOptions(1)
  );
}

export function getAnalyticsPartitionsQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.ANALYTICS_PARTITIONS,
    getScheduledQueueJobOptions(2)
  );
}

export function getEntitlementLifecycleQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.ENTITLEMENT_LIFECYCLE,
    getScheduledQueueJobOptions(2)
  );
}

export function getReminderSweeperQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.REMINDER_SWEEPER,
    getScheduledQueueJobOptions(2)
  );
}

export function getBillingReconcileQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.BILLING_RECONCILE,
    getScheduledQueueJobOptions(2)
  );
}

export function getAccountHardDeleteQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.ACCOUNT_HARD_DELETE,
    getScheduledQueueJobOptions(2)
  );
}

export function getSafeBrowsingCheckQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.SAFE_BROWSING_CHECK,
    getScheduledQueueJobOptions(2)
  );
}

export function getBlockTrashCleanupQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.BLOCK_TRASH_CLEANUP,
    getScheduledQueueJobOptions(2)
  );
}

export function getSchedulePurgeQueue(): Queue<SchedulePurgeJobData> {
  return getOrCreateQueue<SchedulePurgeJobData>(
    QUEUE_NAMES.SCHEDULE_PURGE,
    getDefaultQueueJobOptions()
  );
}

export function getScheduleReconcileQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.SCHEDULE_RECONCILE,
    getScheduledQueueJobOptions(2)
  );
}

export function getDomainVerifyQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.DOMAIN_VERIFY,
    getScheduledQueueJobOptions(2)
  );
}

export function getShortlinkRescanQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.SHORTLINK_RESCAN,
    getScheduledQueueJobOptions(2)
  );
}

export function getBulkProspectImportQueue(): Queue<BulkProspectImportJobData> {
  return getOrCreateQueue<BulkProspectImportJobData>(
    QUEUE_NAMES.BULK_PROSPECT_IMPORT,
    {
      attempts: 1,
      removeOnComplete: 50,
      removeOnFail: 100,
    }
  );
}

export function getInstagramSyncQueue(): Queue<InstagramSyncJobData> {
  return getOrCreateQueue<InstagramSyncJobData>(
    QUEUE_NAMES.INSTAGRAM_SYNC,
    getScheduledQueueJobOptions(2)
  );
}

export function getInstagramTokenRefreshQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.INSTAGRAM_TOKEN_REFRESH,
    getScheduledQueueJobOptions(2)
  );
}

export function getBlockRescanQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.BLOCK_RESCAN,
    getScheduledQueueJobOptions(2)
  );
}

export function getMaintenanceCleanupQueue(): Queue<ScheduledTriggerJobData> {
  return getOrCreateQueue<ScheduledTriggerJobData>(
    QUEUE_NAMES.MAINTENANCE_CLEANUP,
    getScheduledQueueJobOptions(2)
  );
}

export function getEspSyncQueue(): Queue<EspSyncJobData> {
  const env = getEnv();
  return getOrCreateQueue<EspSyncJobData>(QUEUE_NAMES.ESP_SYNC, {
    attempts: env.ESP_DELIVERY_MAX_ATTEMPTS,
    backoff: { type: "exponential" as const, delay: env.ESP_DELIVERY_BACKOFF_MS },
    removeOnComplete: env.QUEUE_KEEP_COMPLETED,
    removeOnFail: env.QUEUE_KEEP_FAILED,
  });
}

export async function enqueueEspLeadSync(submissionId: string): Promise<void> {
  const queue = getEspSyncQueue();
  await queue.add(
    "deliver-lead",
    { submissionId },
    { jobId: `esp-sync-${submissionId}` }
  );
}

export async function closeQueues(): Promise<void> {
  const active = Array.from(queues.values());
  queues.clear();
  await Promise.all(active.map((q) => q.close()));
}
