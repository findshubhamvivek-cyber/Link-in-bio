import { Queue } from "bullmq";
import { getEnv } from "@/config/env";

export const QUEUE_NAMES = {
  IMAGE_PROCESSING: "image-processing",
  LINK_SCAN: "link-scan",
  CACHE_PURGE: "cache-purge",
} as const;

export interface ImageProcessingJobData {
  uploadId: string;
}

export interface LinkScanJobData {
  blockId: string;
  url: string;
}

export interface CachePurgeJobData {
  trigger: "scheduled" | "manual";
}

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

let imageQueue: Queue<ImageProcessingJobData> | null = null;
let linkScanQueue: Queue<LinkScanJobData> | null = null;
let cachePurgeQueue: Queue<CachePurgeJobData> | null = null;

export function getImageProcessingQueue(): Queue<ImageProcessingJobData> {
  if (!imageQueue) {
    imageQueue = new Queue<ImageProcessingJobData>(QUEUE_NAMES.IMAGE_PROCESSING, {
      connection: getBullConnectionConfig(),
      defaultJobOptions: getDefaultQueueJobOptions(),
    });
  }
  return imageQueue;
}

export function getLinkScanQueue(): Queue<LinkScanJobData> {
  if (!linkScanQueue) {
    linkScanQueue = new Queue<LinkScanJobData>(QUEUE_NAMES.LINK_SCAN, {
      connection: getBullConnectionConfig(),
      defaultJobOptions: getDefaultQueueJobOptions(),
    });
  }
  return linkScanQueue;
}

export function getCachePurgeQueue(): Queue<CachePurgeJobData> {
  if (!cachePurgeQueue) {
    cachePurgeQueue = new Queue<CachePurgeJobData>(QUEUE_NAMES.CACHE_PURGE, {
      connection: getBullConnectionConfig(),
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: 100,
        removeOnFail: 200,
      },
    });
  }
  return cachePurgeQueue;
}

export async function closeQueues(): Promise<void> {
  const closers: Array<Promise<void>> = [];
  if (imageQueue) {
    const q = imageQueue;
    imageQueue = null;
    closers.push(q.close());
  }
  if (linkScanQueue) {
    const q = linkScanQueue;
    linkScanQueue = null;
    closers.push(q.close());
  }
  if (cachePurgeQueue) {
    const q = cachePurgeQueue;
    cachePurgeQueue = null;
    closers.push(q.close());
  }
  await Promise.all(closers);
}
