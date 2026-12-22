import Redis from "ioredis";
import { getEnv } from "@/config/env";

let queueRedis: Redis | null = null;
let cacheRedis: Redis | null = null;

export function getQueueRedis(): Redis {
  if (!queueRedis) {
    const env = getEnv();
    queueRedis = new Redis(env.REDIS_QUEUE_URL, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
    });
  }
  return queueRedis;
}

export function getCacheRedis(): Redis {
  if (!cacheRedis) {
    const env = getEnv();
    cacheRedis = new Redis(env.REDIS_CACHE_URL, {
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
    });
  }
  return cacheRedis;
}

export async function pingRedis(): Promise<{ queueMs: number; cacheMs: number }> {
  const queueStart = Date.now();
  await getQueueRedis().ping();
  const queueMs = Date.now() - queueStart;

  const cacheStart = Date.now();
  await getCacheRedis().ping();
  const cacheMs = Date.now() - cacheStart;

  return { queueMs, cacheMs };
}

export async function closeRedis(): Promise<void> {
  const closers: Array<Promise<unknown>> = [];
  if (queueRedis) {
    const client = queueRedis;
    queueRedis = null;
    closers.push(client.quit().catch(() => client.disconnect()));
  }
  if (cacheRedis) {
    const client = cacheRedis;
    cacheRedis = null;
    closers.push(client.quit().catch(() => client.disconnect()));
  }
  await Promise.all(closers);
}
