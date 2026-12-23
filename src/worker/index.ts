import "dotenv/config";
import { Worker } from "bullmq";
import { getEnv } from "@/config/env";
import { closeDb } from "@/db";
import { logger } from "@/lib/logger";
import { closeRedis } from "@/lib/redis";
import { processUploadedImage } from "./processors/image-processor";
import { processLinkScanJob } from "./processors/link-scan-processor";
import {
  closeQueues,
  getBullConnectionConfig,
  QUEUE_NAMES,
  type ImageProcessingJobData,
  type LinkScanJobData,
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

  for (const worker of [imageWorker, linkScanWorker]) {
    worker.on("failed", (job, err) => {
      logger.error({ queue: worker.name, jobId: job?.id, err }, "Worker job failed");
    });
  }

  logger.info(
    {
      app: env.APP_NAME,
      imageConcurrency: env.WORKER_IMAGE_CONCURRENCY,
      linkScanConcurrency: env.WORKER_LINK_SCAN_CONCURRENCY,
    },
    "BullMQ worker started"
  );

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Shutting down BullMQ worker");
    await Promise.all([imageWorker.close(), linkScanWorker.close()]);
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
