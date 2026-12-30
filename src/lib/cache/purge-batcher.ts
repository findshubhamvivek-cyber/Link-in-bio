import type Redis from "ioredis";
import { getEnv } from "@/config/env";
import { logger } from "@/lib/logger";
import { getQueueRedis } from "@/lib/redis";

export function buildProfileCacheTags(
  profileId: string,
  slug: string,
  extraSlugs: string[] = []
): string[] {
  const tags = new Set<string>([
    `p-${profileId}`,
    `s-${slug.trim().toLowerCase()}`,
  ]);
  for (const extra of extraSlugs) {
    const normalized = extra.trim().toLowerCase();
    if (normalized) {
      tags.add(`s-${normalized}`);
    }
  }
  return Array.from(tags);
}

export async function markProfileDirty(input: {
  profileId: string;
  slug: string;
  extraSlugs?: string[];
  redis?: Redis;
  redisKey?: string;
}): Promise<string[]> {
  const env = getEnv();
  const redis = input.redis ?? getQueueRedis();
  const key = input.redisKey ?? env.CF_DIRTY_TAGS_REDIS_KEY;
  const tags = buildProfileCacheTags(input.profileId, input.slug, input.extraSlugs);

  try {
    if (tags.length > 0) {
      await redis.sadd(key, ...tags);
    }
  } catch (error) {
    logger.error({ err: error, tags }, "Failed to enqueue dirty profile cache tags");
  }

  return tags;
}

export async function markDomainDirty(input: {
  domainId: string;
  redis?: Redis;
  redisKey?: string;
}): Promise<string> {
  const env = getEnv();
  const redis = input.redis ?? getQueueRedis();
  const key = input.redisKey ?? env.CF_DIRTY_TAGS_REDIS_KEY;
  const tag = `d-${input.domainId}`;
  try {
    await redis.sadd(key, tag);
  } catch (error) {
    logger.error({ err: error, tag }, "Failed to enqueue dirty custom domain cache tag");
  }
  return tag;
}

export async function getPurgeBacklogSize(redis?: Redis): Promise<number> {
  const env = getEnv();
  const client = redis ?? getQueueRedis();
  return client.scard(env.CF_DIRTY_TAGS_REDIS_KEY);
}

export interface FlushDirtyTagsOptions {
  redis?: Redis;
  fetcher?: typeof fetch;
  zoneId?: string;
  apiToken?: string;
  apiBaseUrl?: string;
  maxTagsPerRequest?: number;
  alertThreshold?: number;
  redisKey?: string;
}

export interface FlushDirtyTagsResult {
  purgedCount: number;
  remainingBacklog: number;
  tags: string[];
  skipped: boolean;
  requeued: boolean;
}

/**
 * Crash-safe batch purge: peeks up to CF_PURGE_MAX_TAGS_PER_REQUEST (<= 100) dirty tags
 * via SRANDMEMBER, issues a single Cloudflare Purge-by-Cache-Tag request with a strict
 * timeout, and removes the tags via SREM only after Cloudflare confirms success.
 * If the worker crashes mid-request or Cloudflare fails, zero tags are lost.
 */
export async function flushDirtyCacheTags(
  options: FlushDirtyTagsOptions = {}
): Promise<FlushDirtyTagsResult> {
  const env = getEnv();
  const redis = options.redis ?? getQueueRedis();
  const fetcher = options.fetcher ?? fetch;
  const redisKey = options.redisKey ?? env.CF_DIRTY_TAGS_REDIS_KEY;
  const maxTags = options.maxTagsPerRequest ?? env.CF_PURGE_MAX_TAGS_PER_REQUEST;
  const alertThreshold = options.alertThreshold ?? env.CF_PURGE_BACKLOG_ALERT_THRESHOLD;
  const zoneId = options.zoneId ?? env.CF_ZONE_ID;
  const apiToken = options.apiToken ?? env.CF_API_TOKEN;
  const apiBaseUrl = (options.apiBaseUrl ?? env.CF_API_BASE_URL).replace(/\/$/, "");

  const initialBacklog = await redis.scard(redisKey);
  if (initialBacklog === 0) {
    return {
      purgedCount: 0,
      remainingBacklog: 0,
      tags: [],
      skipped: false,
      requeued: false,
    };
  }

  if (initialBacklog >= alertThreshold) {
    logger.warn(
      { backlog: initialBacklog, alertThreshold },
      "Cloudflare cache purge backlog exceeded alert threshold"
    );
  }

  const rawPeeked: unknown = await redis.srandmember(redisKey, maxTags);
  const tags = Array.isArray(rawPeeked)
    ? rawPeeked.filter((t): t is string => typeof t === "string" && t.length > 0)
    : typeof rawPeeked === "string" && rawPeeked.length > 0
      ? [rawPeeked]
      : [];

  if (tags.length === 0) {
    return {
      purgedCount: 0,
      remainingBacklog: await redis.scard(redisKey),
      tags: [],
      skipped: false,
      requeued: false,
    };
  }

  if (!zoneId || !apiToken) {
    await redis.srem(redisKey, ...tags);
    logger.debug(
      { tagCount: tags.length },
      "Cloudflare CF_ZONE_ID/CF_API_TOKEN not configured; draining dirty tags locally"
    );
    return {
      purgedCount: tags.length,
      remainingBacklog: await redis.scard(redisKey),
      tags,
      skipped: true,
      requeued: false,
    };
  }

  try {
    const response = await fetcher(`${apiBaseUrl}/zones/${zoneId}/purge_cache`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ tags }),
      signal: AbortSignal.timeout(env.CF_PURGE_TIMEOUT_MS),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(`Cloudflare purge returned HTTP ${response.status}: ${errorText}`);
    }

    const payload = (await response.json()) as { success?: boolean; errors?: unknown[] };
    if (payload.success === false) {
      throw new Error(`Cloudflare purge rejected tags: ${JSON.stringify(payload.errors ?? [])}`);
    }

    await redis.srem(redisKey, ...tags);
    const remainingBacklog = await redis.scard(redisKey);
    logger.info(
      { purgedCount: tags.length, remainingBacklog },
      "Cloudflare cache tags purged"
    );

    return {
      purgedCount: tags.length,
      remainingBacklog,
      tags,
      skipped: false,
      requeued: false,
    };
  } catch (error) {
    // Tags were never removed from the Redis set, so they remain queued for the next retry
    const remainingBacklog = await redis.scard(redisKey);
    logger.error(
      { err: error, requeuedCount: tags.length, remainingBacklog },
      "Cloudflare cache purge failed; tags preserved in backlog for retry"
    );
    return {
      purgedCount: 0,
      remainingBacklog,
      tags,
      skipped: false,
      requeued: true,
    };
  }
}

/**
 * Drains multiple batches per scheduler tick (up to CF_PURGE_MAX_BATCHES_PER_TICK)
 * while respecting Cloudflare Free plan rate limits and stopping immediately on error.
 */
export async function flushDirtyCacheTagsLoop(
  options: FlushDirtyTagsOptions & { maxBatches?: number } = {}
): Promise<{ totalPurged: number; batchesRun: number; remainingBacklog: number }> {
  const env = getEnv();
  const maxBatches = options.maxBatches ?? env.CF_PURGE_MAX_BATCHES_PER_TICK;
  let totalPurged = 0;
  let batchesRun = 0;
  let remainingBacklog = 0;

  for (let i = 0; i < maxBatches; i++) {
    const result = await flushDirtyCacheTags(options);
    remainingBacklog = result.remainingBacklog;
    if (result.requeued || result.tags.length === 0) {
      break;
    }
    batchesRun += 1;
    totalPurged += result.purgedCount;
    if (remainingBacklog === 0) {
      break;
    }
  }

  return { totalPurged, batchesRun, remainingBacklog };
}

export async function purgeByHostsOrPrefixes(input: {
  hosts?: string[];
  prefixes?: string[];
  fetcher?: typeof fetch;
  zoneId?: string;
  apiToken?: string;
  apiBaseUrl?: string;
}): Promise<{ ok: boolean; skipped?: boolean }> {
  const env = getEnv();
  const zoneId = input.zoneId ?? env.CF_ZONE_ID;
  const apiToken = input.apiToken ?? env.CF_API_TOKEN;
  const apiBaseUrl = (input.apiBaseUrl ?? env.CF_API_BASE_URL).replace(/\/$/, "");
  const fetcher = input.fetcher ?? fetch;

  const body: Record<string, string[]> = {};
  if (input.hosts && input.hosts.length > 0) body.hosts = input.hosts;
  if (input.prefixes && input.prefixes.length > 0) body.prefixes = input.prefixes;
  if (Object.keys(body).length === 0) {
    throw new Error("Provide at least one host or prefix for emergency purge.");
  }

  if (!zoneId || !apiToken) {
    logger.warn({ body }, "Emergency purge skipped because Cloudflare credentials are unset");
    return { ok: true, skipped: true };
  }

  const response = await fetcher(`${apiBaseUrl}/zones/${zoneId}/purge_cache`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(env.CF_PURGE_TIMEOUT_MS),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Cloudflare emergency purge failed (${response.status}): ${text}`);
  }

  return { ok: true };
}
