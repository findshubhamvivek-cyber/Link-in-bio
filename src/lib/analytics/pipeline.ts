import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type Redis from "ioredis";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { analyticsHourlyRollups, blocks, profiles } from "@/db/schema";
import { logger } from "@/lib/logger";
import { getQueueRedis } from "@/lib/redis";
import type { AnalyticsEventKind, QueuedAnalyticsEvent } from "./beacon";

const DAY_MS = 24 * 60 * 60 * 1000;
const PARTITION_NAME_REGEX = /^analytics_events_(\d{4})_(\d{2})$/;

const queuedEventSchema = z.object({
  profileId: z.string().uuid(),
  eventType: z.enum(["VIEW", "CLICK", "LITE_REFERRAL", "SHORTLINK_CLICK", "QR_SCAN"]),
  blockId: z.string().uuid().nullable(),
  pageMode: z.enum(["FULL", "LITE"]),
  referrerHost: z.string().min(1).max(120),
  countryCode: z.string().length(2).nullable(),
  deviceType: z.enum(["mobile", "tablet", "desktop"]),
  occurredAt: z.string(),
});

function formatMonthPartitionName(year: number, monthIndexZeroBased: number): string {
  const mm = String(monthIndexZeroBased + 1).padStart(2, "0");
  return `analytics_events_${year}_${mm}`;
}

export function sanitizeTimezone(timezone: string | null | undefined): string {
  const candidate = timezone?.trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate });
    return candidate;
  } catch {
    return "UTC";
  }
}

/**
 * Ensures native PostgreSQL monthly range partitions exist for [current-1 .. current+2]
 * and drops raw partitions older than ANALYTICS_RAW_RETENTION_DAYS (90 days).
 */
export async function ensureMonthlyAnalyticsPartitions(
  options: {
    db?: Database;
    now?: Date;
    retentionDays?: number;
  } = {}
): Promise<{ ensured: string[]; dropped: string[] }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const retentionDays = options.retentionDays ?? env.ANALYTICS_RAW_RETENTION_DAYS;

  const baseYear = now.getUTCFullYear();
  const baseMonth = now.getUTCMonth();
  const ensured: string[] = [];

  for (const offset of [-1, 0, 1, 2]) {
    const start = new Date(Date.UTC(baseYear, baseMonth + offset, 1, 0, 0, 0));
    const end = new Date(Date.UTC(baseYear, baseMonth + offset + 1, 1, 0, 0, 0));
    const tableName = formatMonthPartitionName(start.getUTCFullYear(), start.getUTCMonth());

    if (!PARTITION_NAME_REGEX.test(tableName)) {
      continue;
    }

    await db.execute(
      sql.raw(
        `CREATE TABLE IF NOT EXISTS "${tableName}" PARTITION OF "analytics_events" FOR VALUES FROM ('${start.toISOString()}') TO ('${end.toISOString()}')`
      )
    );
    ensured.push(tableName);
  }

  // Inspect attached child partitions and drop those whose entire month ended before cutoff
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  const childrenResult = await db.execute(sql`
    SELECT c.relname AS partition_name
    FROM pg_inherits i
    JOIN pg_class p ON p.oid = i.inhparent
    JOIN pg_class c ON c.oid = i.inhrelid
    WHERE p.relname = 'analytics_events'
  `);

  const dropped: string[] = [];
  const rows = (childrenResult.rows ?? []) as Array<{ partition_name?: string }>;

  for (const row of rows) {
    const name = row.partition_name ?? "";
    const match = PARTITION_NAME_REGEX.exec(name);
    if (!match) continue;

    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    const partitionEnd = new Date(Date.UTC(year, monthIndex + 1, 1, 0, 0, 0));

    if (partitionEnd <= cutoff) {
      await db.execute(sql.raw(`DROP TABLE IF EXISTS "${name}"`));
      dropped.push(name);
    }
  }

  if (dropped.length > 0) {
    logger.info({ ensured, dropped, retentionDays }, "Rotated monthly analytics_events partitions");
  }

  return { ensured, dropped };
}

function truncateToUtcHour(date: Date): Date {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      date.getUTCHours(),
      0,
      0,
      0
    )
  );
}

/**
 * 5-second worker flush:
 * Pops up to ANALYTICS_FLUSH_BATCH_SIZE events from redis-queue, filters to valid profiles,
 * bulk-inserts into partitioned `analytics_events`, and upserts `analytics_hourly_rollups`.
 */
export async function flushAnalyticsEventsBatch(
  options: {
    db?: Database;
    queueRedis?: Redis;
    batchSize?: number;
    listKey?: string;
  } = {}
): Promise<{
  popped: number;
  inserted: number;
  rollupsUpserted: number;
  droppedInvalid: number;
}> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const queueRedis = options.queueRedis ?? getQueueRedis();
  const batchSize = options.batchSize ?? env.ANALYTICS_FLUSH_BATCH_SIZE;
  const listKey = options.listKey ?? env.ANALYTICS_REDIS_LIST_KEY;

  const rawPopped: unknown = await queueRedis.lpop(listKey, batchSize);
  const rawItems = Array.isArray(rawPopped)
    ? rawPopped.filter((item): item is string => typeof item === "string")
    : typeof rawPopped === "string"
      ? [rawPopped]
      : [];

  if (rawItems.length === 0) {
    return { popped: 0, inserted: 0, rollupsUpserted: 0, droppedInvalid: 0 };
  }

  const parsedEvents: QueuedAnalyticsEvent[] = [];
  let droppedInvalid = 0;

  for (const raw of rawItems) {
    try {
      const parsed = queuedEventSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        droppedInvalid += 1;
        continue;
      }
      const occurred = new Date(parsed.data.occurredAt);
      if (Number.isNaN(occurred.getTime())) {
        droppedInvalid += 1;
        continue;
      }
      parsedEvents.push(parsed.data);
    } catch {
      droppedInvalid += 1;
    }
  }

  if (parsedEvents.length === 0) {
    return { popped: rawItems.length, inserted: 0, rollupsUpserted: 0, droppedInvalid };
  }

  // Verify profileIds exist so spoofed UUIDs sent to unauthenticated /_e never abort a batch
  const uniqueProfileIds = Array.from(new Set(parsedEvents.map((e) => e.profileId)));
  const existingProfiles = await db
    .select({ id: profiles.id })
    .from(profiles)
    .where(inArray(profiles.id, uniqueProfileIds));
  const validProfileSet = new Set(existingProfiles.map((p) => p.id));

  const validEvents = parsedEvents.filter((e) => validProfileSet.has(e.profileId));
  droppedInvalid += parsedEvents.length - validEvents.length;

  if (validEvents.length === 0) {
    return { popped: rawItems.length, inserted: 0, rollupsUpserted: 0, droppedInvalid };
  }

  // Bulk insert raw rows into monthly range-partitioned analytics_events
  const valueFragments = validEvents.map((e) => {
    const occurredAt = new Date(e.occurredAt);
    return sql`(${e.profileId}::uuid, ${e.eventType}::analytics_event_type, ${e.blockId}::uuid, ${e.pageMode}::analytics_page_mode, ${e.referrerHost}, ${e.countryCode}, ${e.deviceType}, ${occurredAt})`;
  });

  await db.execute(sql`
    INSERT INTO "analytics_events" (
      "profile_id",
      "event_type",
      "block_id",
      "page_mode",
      "referrer_host",
      "country_code",
      "device_type",
      "occurred_at"
    )
    VALUES ${sql.join(valueFragments, sql`, `)}
  `);

  // Aggregate batch in memory and upsert permanent hourly rollups
  const rollupMap = new Map<
    string,
    {
      profileId: string;
      bucketHour: Date;
      eventType: AnalyticsEventKind;
      blockKey: string;
      pageMode: "FULL" | "LITE";
      referrerHost: string;
      count: number;
    }
  >();

  for (const e of validEvents) {
    const bucketHour = truncateToUtcHour(new Date(e.occurredAt));
    const blockKey = e.blockId ?? "";
    const key = `${e.profileId}|${bucketHour.toISOString()}|${e.eventType}|${blockKey}|${e.pageMode}|${e.referrerHost}`;
    const existing = rollupMap.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      rollupMap.set(key, {
        profileId: e.profileId,
        bucketHour,
        eventType: e.eventType,
        blockKey,
        pageMode: e.pageMode,
        referrerHost: e.referrerHost,
        count: 1,
      });
    }
  }

  const now = new Date();
  const rollupRows = Array.from(rollupMap.values());

  await db
    .insert(analyticsHourlyRollups)
    .values(
      rollupRows.map((r) => ({
        profileId: r.profileId,
        bucketHour: r.bucketHour,
        eventType: r.eventType,
        blockKey: r.blockKey,
        pageMode: r.pageMode,
        referrerHost: r.referrerHost,
        count: r.count,
        updatedAt: now,
      }))
    )
    .onConflictDoUpdate({
      target: [
        analyticsHourlyRollups.profileId,
        analyticsHourlyRollups.bucketHour,
        analyticsHourlyRollups.eventType,
        analyticsHourlyRollups.blockKey,
        analyticsHourlyRollups.pageMode,
        analyticsHourlyRollups.referrerHost,
      ],
      set: {
        count: sql`${analyticsHourlyRollups.count} + excluded.count`,
        updatedAt: now,
      },
    });

  return {
    popped: rawItems.length,
    inserted: validEvents.length,
    rollupsUpserted: rollupRows.length,
    droppedInvalid,
  };
}

export async function recordLiteReferralSignup(
  db: Database,
  rawSlug: string,
  now: Date = new Date()
): Promise<string | null> {
  const normalized = rawSlug.trim().toLowerCase();
  if (!normalized) return null;

  const [profile] = await db
    .select({ id: profiles.id, slug: profiles.slug })
    .from(profiles)
    .where(eq(profiles.slug, normalized))
    .limit(1);

  if (!profile) {
    return null;
  }

  await db.execute(sql`
    INSERT INTO "analytics_events" (
      "profile_id",
      "event_type",
      "block_id",
      "page_mode",
      "referrer_host",
      "country_code",
      "device_type",
      "occurred_at"
    )
    VALUES (${profile.id}::uuid, 'LITE_REFERRAL'::analytics_event_type, NULL, 'LITE'::analytics_page_mode, 'direct', NULL, 'desktop', ${now})
  `);

  const bucketHour = truncateToUtcHour(now);
  await db
    .insert(analyticsHourlyRollups)
    .values({
      profileId: profile.id,
      bucketHour,
      eventType: "LITE_REFERRAL",
      blockKey: "",
      pageMode: "LITE",
      referrerHost: "direct",
      count: 1,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        analyticsHourlyRollups.profileId,
        analyticsHourlyRollups.bucketHour,
        analyticsHourlyRollups.eventType,
        analyticsHourlyRollups.blockKey,
        analyticsHourlyRollups.pageMode,
        analyticsHourlyRollups.referrerHost,
      ],
      set: {
        count: sql`${analyticsHourlyRollups.count} + 1`,
        updatedAt: now,
      },
    });

  return profile.slug;
}

export interface DailyAnalyticsPoint {
  date: string;
  views: number;
  clicks: number;
}

export interface TopLinkMetric {
  blockId: string;
  title: string;
  url: string | null;
  clicks: number;
}

export interface TopReferrerMetric {
  referrerHost: string;
  views: number;
}

export interface ProfileAnalyticsOverview {
  locked: boolean;
  timezone: string;
  days: number;
  totals: {
    views: number;
    clicks: number;
    ctr: number;
    liteReferrals: number;
  };
  dailySeries: DailyAnalyticsPoint[];
  topLinks: TopLinkMetric[];
  topReferrers: TopReferrerMetric[];
}

function buildLocalDateKeys(days: number, timezone: string, now: Date): string[] {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const sample = new Date(now.getTime() - i * DAY_MS);
    keys.push(formatter.format(sample));
  }
  return Array.from(new Set(keys));
}

export async function getProfileAnalytics(input: {
  db?: Database;
  profileId: string;
  timezone: string;
  days: number;
  isLite: boolean;
  now?: Date;
}): Promise<ProfileAnalyticsOverview> {
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();
  const safeTz = sanitizeTimezone(input.timezone);
  const since = new Date(now.getTime() - input.days * DAY_MS);

  const totalsRows = await db
    .select({
      eventType: analyticsHourlyRollups.eventType,
      total: sql<number>`coalesce(sum(${analyticsHourlyRollups.count}), 0)`,
    })
    .from(analyticsHourlyRollups)
    .where(
      and(
        eq(analyticsHourlyRollups.profileId, input.profileId),
        gte(analyticsHourlyRollups.bucketHour, since)
      )
    )
    .groupBy(analyticsHourlyRollups.eventType);

  let views = 0;
  let clicks = 0;
  let liteReferrals = 0;
  for (const row of totalsRows) {
    if (row.eventType === "VIEW") views = Number(row.total);
    else if (row.eventType === "CLICK") clicks = Number(row.total);
    else if (row.eventType === "LITE_REFERRAL") liteReferrals = Number(row.total);
  }

  const ctr = views > 0 ? Math.round((clicks / views) * 1000) / 10 : 0;

  if (input.isLite) {
    return {
      locked: true,
      timezone: safeTz,
      days: input.days,
      totals: { views, clicks, ctr, liteReferrals },
      dailySeries: [],
      topLinks: [],
      topReferrers: [],
    };
  }

  // Group hourly rollups into creator-local days at query time (GROUP BY 1 avoids duplicate $param mismatch)
  const localDayExpr = sql<string>`to_char(${analyticsHourlyRollups.bucketHour} AT TIME ZONE ${safeTz}, 'YYYY-MM-DD')`;

  const dailyRows = await db
    .select({
      localDate: localDayExpr,
      eventType: analyticsHourlyRollups.eventType,
      total: sql<number>`coalesce(sum(${analyticsHourlyRollups.count}), 0)`,
    })
    .from(analyticsHourlyRollups)
    .where(
      and(
        eq(analyticsHourlyRollups.profileId, input.profileId),
        gte(analyticsHourlyRollups.bucketHour, since)
      )
    )
    .groupBy(sql`1`, analyticsHourlyRollups.eventType);

  const byDay = new Map<string, { views: number; clicks: number }>();
  for (const key of buildLocalDateKeys(input.days, safeTz, now)) {
    byDay.set(key, { views: 0, clicks: 0 });
  }
  for (const row of dailyRows) {
    const bucket = byDay.get(row.localDate) ?? { views: 0, clicks: 0 };
    if (row.eventType === "VIEW") bucket.views += Number(row.total);
    if (row.eventType === "CLICK") bucket.clicks += Number(row.total);
    byDay.set(row.localDate, bucket);
  }

  const dailySeries = Array.from(byDay.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, counts]) => ({
      date,
      views: counts.views,
      clicks: counts.clicks,
    }));

  const clickRows = await db
    .select({
      blockKey: analyticsHourlyRollups.blockKey,
      total: sql<number>`coalesce(sum(${analyticsHourlyRollups.count}), 0)`,
    })
    .from(analyticsHourlyRollups)
    .where(
      and(
        eq(analyticsHourlyRollups.profileId, input.profileId),
        eq(analyticsHourlyRollups.eventType, "CLICK"),
        gte(analyticsHourlyRollups.bucketHour, since)
      )
    )
    .groupBy(analyticsHourlyRollups.blockKey)
    .orderBy(desc(sql`sum(${analyticsHourlyRollups.count})`))
    .limit(10);

  const validBlockIds = clickRows
    .map((r) => r.blockKey)
    .filter((k) => /^[0-9a-f-]{36}$/i.test(k));

  const blockMetaMap = new Map<string, { title: string; url: string | null }>();
  if (validBlockIds.length > 0) {
    const blockRows = await db
      .select({ id: blocks.id, title: blocks.title, url: blocks.url })
      .from(blocks)
      .where(inArray(blocks.id, validBlockIds));
    for (const b of blockRows) {
      blockMetaMap.set(b.id, { title: b.title || b.url || "Untitled link", url: b.url });
    }
  }

  const topLinks: TopLinkMetric[] = validBlockIds.map((blockId) => {
    const row = clickRows.find((r) => r.blockKey === blockId);
    const meta = blockMetaMap.get(blockId);
    return {
      blockId,
      title: meta?.title ?? "Deleted link",
      url: meta?.url ?? null,
      clicks: Number(row?.total ?? 0),
    };
  });

  const referrerRows = await db
    .select({
      referrerHost: analyticsHourlyRollups.referrerHost,
      total: sql<number>`coalesce(sum(${analyticsHourlyRollups.count}), 0)`,
    })
    .from(analyticsHourlyRollups)
    .where(
      and(
        eq(analyticsHourlyRollups.profileId, input.profileId),
        eq(analyticsHourlyRollups.eventType, "VIEW"),
        gte(analyticsHourlyRollups.bucketHour, since)
      )
    )
    .groupBy(analyticsHourlyRollups.referrerHost)
    .orderBy(desc(sql`sum(${analyticsHourlyRollups.count})`))
    .limit(8);

  const topReferrers: TopReferrerMetric[] = referrerRows.map((r) => ({
    referrerHost: r.referrerHost,
    views: Number(r.total),
  }));

  return {
    locked: false,
    timezone: safeTz,
    days: input.days,
    totals: { views, clicks, ctr, liteReferrals },
    dailySeries,
    topLinks,
    topReferrers,
  };
}
