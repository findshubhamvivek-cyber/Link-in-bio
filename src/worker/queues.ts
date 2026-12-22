import { Queue } from "bullmq";
import { getEnv } from "@/config/env";

export const QUEUE_NAMES = {
  IMAGE_PROCESSING: "image-processing",
  LINK_SCAN: "link-scan",
} as const;

export interface ImageProcessingJobData {
  uploadId: string;
}

export interface LinkScanJobData {
  blockId: string;
  url: string;
}

export function getBullConnectionConfig() {
  const env = getEnv();
  return {
    url: env.REDIS_QUEUE_URL,
    maxRetriesPerRequest: null,
  };
}

let imageQueue: Queue<ImageProcessingJobData> | null = null;
let linkScanQueue: Queue<LinkScanJobData> | null = null;

export function getImageProcessingQueue(): Queue<ImageProcessingJobData> {
  if (!imageQueue) {
    imageQueue = new Queue<ImageProcessingJobData>(QUEUE_NAMES.IMAGE_PROCESSING, {
      connection: getBullConnectionConfig(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 2000 },
        removeOnComplete: 500,
        removeOnFail: 1000,
      },
    });
  }
  return imageQueue;
}

export function getLinkScanQueue(): Queue<LinkScanJobData> {
  if (!linkScanQueue) {
    linkScanQueue = new Queue<LinkScanJobData>(QUEUE_NAMES.LINK_SCAN, {
      connection: getBullConnectionConfig(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 3000 },
        removeOnComplete: 1000,
        removeOnFail: 1000,
      },
    });
  }
  return linkScanQueue;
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
  await Promise.all(closers);
}
