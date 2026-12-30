import type { Queue } from "bullmq";
import { and, eq, gte, isNull, lte, or } from "drizzle-orm";
import type Redis from "ioredis";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { blocks, profiles, workspaces } from "@/db/schema";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import { logger } from "@/lib/logger";
import { getCacheRedis } from "@/lib/redis";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";
import { getSchedulePurgeQueue, type SchedulePurgeJobData } from "@/worker/queues";
export {
  isBlockWithinScheduleWindow,
  toDateOrNull,
  validateScheduleWindow,
} from "./window";

export function buildScheduleJobId(
  blockId: string,
  edge: "publish" | "unpublish"
): string {
  // BullMQ prohibits ':' inside custom job IDs; use hyphenated deterministic IDs.
  return `sched-${edge === "publish" ? "pub" : "unpub"}-${blockId}`;
}

export async function removeBlockSchedulePurgeJobs(
  blockId: string,
  queue: Queue<SchedulePurgeJobData> = getSchedulePurgeQueue()
): Promise<void> {
  const ids = [
    buildScheduleJobId(blockId, "publish"),
    buildScheduleJobId(blockId, "unpublish"),
  ];
  for (const id of ids) {
    try {
      const existing = await queue.getJob(id);
      if (existing) {
        await existing.remove();
      }
    } catch (error) {
      logger.warn({ err: error, jobId: id }, "Could not remove old schedule-purge job");
    }
  }
}

export async function syncBlockSchedulePurgeJobs(input: {
  blockId: string;
  profileId: string;
  slug: string;
  publishAt: Date | null;
  unpublishAt: Date | null;
  now?: Date;
  queue?: Queue<SchedulePurgeJobData>;
}): Promise<{ scheduledEdges: Array<"publish" | "unpublish"> }> {
  const queue = input.queue ?? getSchedulePurgeQueue();
  const now = input.now ?? new Date();
  await removeBlockSchedulePurgeJobs(input.blockId, queue);

  const scheduledEdges: Array<"publish" | "unpublish"> = [];
  const edges: Array<{ edge: "publish" | "unpublish"; at: Date | null }> = [
    { edge: "publish", at: input.publishAt },
    { edge: "unpublish", at: input.unpublishAt },
  ];

  for (const item of edges) {
    if (!item.at) continue;
    const delayMs = item.at.getTime() - now.getTime();
    if (delayMs <= 0) continue;

    await queue.add(
      `schedule-${item.edge}`,
      {
        profileId: input.profileId,
        slug: input.slug,
        blockId: input.blockId,
        edge: item.edge,
      },
      {
        jobId: buildScheduleJobId(input.blockId, item.edge),
        delay: delayMs,
      }
    );
    scheduledEdges.push(item.edge);
  }

  return { scheduledEdges };
}

/**
 * Executed by the BullMQ `schedule-purge` worker when a block's publishAt or unpublishAt
 * timestamp arrives. Skips Lite workspaces and marks active FULL profiles dirty for edge purge.
 */
export async function processSchedulePurgeJob(
  data: SchedulePurgeJobData,
  options: { db?: Database; now?: Date; redisKey?: string } = {}
): Promise<{ purged: boolean; reason?: string }> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const [record] = await db
    .select({
      profileId: profiles.id,
      slug: profiles.slug,
      workspace: workspaces,
    })
    .from(profiles)
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .where(eq(profiles.id, data.profileId))
    .limit(1);

  if (!record) {
    return { purged: false, reason: "profile_not_found" };
  }

  if (!isWorkspaceFullAccess(record.workspace, now)) {
    return { purged: false, reason: "workspace_not_full" };
  }

  await markProfileDirty({
    profileId: record.profileId,
    slug: record.slug,
    redisKey: options.redisKey,
  });

  logger.info(
    { profileId: record.profileId, blockId: data.blockId, edge: data.edge },
    "Triggered edge cache purge for scheduled block transition"
  );

  return { purged: true };
}

const SCHEDULE_RECONCILE_WATERMARK_KEY = "schedule:last_reconciled_at";
const MAX_WATERMARK_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Safety-net periodic reconciler: scans active blocks whose publishAt or unpublishAt crossed
 * since the last persisted reconciliation watermark (plus SCHEDULE_RECONCILE_BUFFER_SECONDS)
 * and marks those FULL profiles dirty, guaranteeing scheduled visibility transitions survive
 * both Redis restarts and worker outages longer than a single reconcile tick.
 */
export async function reconcileRecentlyTriggeredSchedules(
  options: {
    db?: Database;
    now?: Date;
    lookbackSeconds?: number;
    redisKey?: string;
    cacheRedis?: Redis;
  } = {}
): Promise<{ reconciledProfiles: number }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const cacheRedis = options.cacheRedis ?? getCacheRedis();
  const defaultLookbackMs =
    (env.SCHEDULE_RECONCILE_INTERVAL_SECONDS + env.SCHEDULE_RECONCILE_BUFFER_SECONDS) * 1000;

  let windowStart: Date;
  if (options.lookbackSeconds !== undefined) {
    windowStart = new Date(now.getTime() - options.lookbackSeconds * 1000);
  } else {
    const rawWatermark = await cacheRedis
      .get(SCHEDULE_RECONCILE_WATERMARK_KEY)
      .catch(() => null);
    const parsedWatermark = rawWatermark ? Number.parseInt(rawWatermark, 10) : Number.NaN;
    if (
      Number.isFinite(parsedWatermark) &&
      parsedWatermark < now.getTime() &&
      now.getTime() - parsedWatermark <= MAX_WATERMARK_LOOKBACK_MS
    ) {
      windowStart = new Date(
        Math.min(
          now.getTime() - defaultLookbackMs,
          parsedWatermark - env.SCHEDULE_RECONCILE_BUFFER_SECONDS * 1000
        )
      );
    } else {
      windowStart = new Date(now.getTime() - defaultLookbackMs);
    }
  }

  const rows = await db
    .select({
      profileId: profiles.id,
      slug: profiles.slug,
      workspace: workspaces,
    })
    .from(blocks)
    .innerJoin(profiles, eq(profiles.id, blocks.profileId))
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .where(
      and(
        isNull(blocks.deletedAt),
        eq(blocks.isHidden, false),
        or(
          and(gte(blocks.publishAt, windowStart), lte(blocks.publishAt, now)),
          and(gte(blocks.unpublishAt, windowStart), lte(blocks.unpublishAt, now))
        )
      )
    );

  const seenProfileIds = new Set<string>();
  for (const row of rows) {
    if (seenProfileIds.has(row.profileId)) continue;
    if (!isWorkspaceFullAccess(row.workspace, now)) continue;
    seenProfileIds.add(row.profileId);
    await markProfileDirty({
      profileId: row.profileId,
      slug: row.slug,
      redisKey: options.redisKey,
    });
  }

  if (options.lookbackSeconds === undefined) {
    await cacheRedis
      .set(SCHEDULE_RECONCILE_WATERMARK_KEY, String(now.getTime()), "EX", 604800)
      .catch(() => undefined);
  }

  if (seenProfileIds.size > 0) {
    logger.info(
      { reconciledProfiles: seenProfileIds.size },
      "Reconciled recently crossed block schedule transitions"
    );
  }

  return { reconciledProfiles: seenProfileIds.size };
}
