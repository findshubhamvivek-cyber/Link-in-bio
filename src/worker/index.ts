import "dotenv/config";
import { Worker } from "bullmq";
import { getEnv } from "@/config/env";
import { closeDb } from "@/db";
import { flushDirtyCacheTags } from "@/lib/cache/purge-batcher";
import { recycleExpiredProspects } from "@/lib/growth/prospect-cleanup";
import { logger } from "@/lib/logger";
import { closeRedis } from "@/lib/redis";
import { processUploadedImage } from "./processors/image-processor";
import { processLinkScanJob } from "./processors/link-scan-processor";
import {
  closeQueues,
  getBullConnectionConfig,
  getCachePurgeQueue,
  getProspectCleanupQueue,
  QUEUE_NAMES,
  type CachePurgeJobData,
  type ImageProcessingJobData,
  type LinkScanJobData,
  type ProspectCleanupJobData,
} from "./queues";

async function startWorker() {
  const env = getEnv();
  const connection = getBullConnectionConfig();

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

  const cachePurgeWorker = new Worker<CachePurgeJobData>(
    QUEUE_NAMES.CACHE_PURGE,
    async () => {
      await flushDirtyCacheTags();
    },
    { connection, concurrency: 1 }
  );

  const prospectCleanupWorker = new Worker<ProspectCleanupJobData>(
    QUEUE_NAMES.PROSPECT_CLEANUP,
    async () => {
      await recycleExpiredProspects();
    },
    { connection, concurrency: 1 }
  );

  await getCachePurgeQueue().upsertJobScheduler(
    "cloudflare-purge-batcher",
    { every: env.CF_PURGE_INTERVAL_SECONDS * 1000 },
    {
      name: "flush-dirty-tags",
      data: { trigger: "scheduled" },
    }
  );

  await getProspectCleanupQueue().upsertJobScheduler(
    "prospect-ttl-cleanup",
    { every: env.PROSPECT_CLEANUP_INTERVAL_SECONDS * 1000 },
    {
      name: "recycle-expired-prospects",
      data: { trigger: "scheduled" },
    }
  );

  for (const worker of [
    imageWorker,
    linkScanWorker,
    cachePurgeWorker,
    prospectCleanupWorker,
  ]) {
    worker.on("failed", (job, err) => {
      logger.error({ queue: worker.name, jobId: job?.id, err }, "Worker job failed");
    });
  }

  logger.info(
    {
      app: env.APP_NAME,
      imageConcurrency: env.WORKER_IMAGE_CONCURRENCY,
      linkScanConcurrency: env.WORKER_LINK_SCAN_CONCURRENCY,
      purgeIntervalSeconds: env.CF_PURGE_INTERVAL_SECONDS,
      prospectCleanupIntervalSeconds: env.PROSPECT_CLEANUP_INTERVAL_SECONDS,
    },
    "BullMQ worker started"
  );

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Shutting down BullMQ worker");
    await Promise.all([
      imageWorker.close(),
      linkScanWorker.close(),
      cachePurgeWorker.close(),
      prospectCleanupWorker.close(),
    ]);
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
