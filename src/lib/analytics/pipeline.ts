import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type Redis from "ioredis";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { analyticsHourlyRollups, blocks, profiles, workspaces } from "@/db/schema";
import { logger } from "@/lib/logger";
import { getQueueRedis } from "@/lib/redis";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";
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

async function ensurePartitionForUtcDate(db: Database, date: Date): Promise<string | null> {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const start = new Date(Date.UTC(year, month, 1, 0, 0, 0));
  const end = new Date(Date.UTC(year, month + 1, 1, 0, 0, 0));
  const tableName = formatMonthPartitionName(start.getUTCFullYear(), start.getUTCMonth());
  if (!PARTITION_NAME_REGEX.test(tableName)) {
    return null;
  }

  await db.execute(
    sql.raw(
      `CREATE TABLE IF NOT EXISTS "${tableName}" PARTITION OF "analytics_events" FOR VALUES FROM ('${start.toISOString()}') TO ('${end.toISOString()}')`
    )
  );
  return tableName;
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
    const sample = new Date(Date.UTC(baseYear, baseMonth + offset, 1, 0, 0, 0));
    const tableName = await ensurePartitionForUtcDate(db, sample);
    if (tableName) {
      ensured.push(tableName);
    }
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
 * Pops up to ANALYTICS_FLUSH_BATCH_SIZE events from redis-queue, filters to valid profiles and
 * in-range retention dates, auto-ensures target monthly partitions, atomically writes raw rows +
 * hourly rollups in a single transaction, and re-queues popped items back to Redis on transient DB error.
 */
export async function flushAnalyticsEventsBatch(
  options: {
    db?: Database;
    queueRedis?: Redis;
    batchSize?: number;
    listKey?: string;
    now?: Date;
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
  const now = options.now ?? new Date();

  const rawPopped: unknown = await queueRedis.lpop(listKey, batchSize);
  const rawItems = Array.isArray(rawPopped)
    ? rawPopped.filter((item): item is string => typeof item === "string")
    : typeof rawPopped === "string"
      ? [rawPopped]
      : [];

  if (rawItems.length === 0) {
    return { popped: 0, inserted: 0, rollupsUpserted: 0, droppedInvalid: 0 };
  }

  const minAllowedTs = now.getTime() - env.ANALYTICS_RAW_RETENTION_DAYS * DAY_MS;
  const maxAllowedTs = now.getTime() + 35 * DAY_MS;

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
      const ts = occurred.getTime();
      if (Number.isNaN(ts) || ts < minAllowedTs || ts > maxAllowedTs) {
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

  try {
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

    // Auto-ensure monthly partitions for every distinct month present in the batch
    const seenMonths = new Set<string>();
    for (const e of validEvents) {
      const occurredAt = new Date(e.occurredAt);
      const monthKey = `${occurredAt.getUTCFullYear()}-${occurredAt.getUTCMonth()}`;
      if (!seenMonths.has(monthKey)) {
        seenMonths.add(monthKey);
        await ensurePartitionForUtcDate(db, occurredAt);
      }
    }

    const valueFragments = validEvents.map((e) => {
      const occurredAt = new Date(e.occurredAt);
      return sql`(${e.profileId}::uuid, ${e.eventType}::analytics_event_type, ${e.blockId}::uuid, ${e.pageMode}::analytics_page_mode, ${e.referrerHost}, ${e.countryCode}, ${e.deviceType}, ${occurredAt})`;
    });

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

    const rollupRows = Array.from(rollupMap.values());

    await db.transaction(async (tx) => {
      await tx.execute(sql`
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

      await tx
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
    });

    return {
      popped: rawItems.length,
      inserted: validEvents.length,
      rollupsUpserted: rollupRows.length,
      droppedInvalid,
    };
  } catch (error) {
    // Crash-safe recovery: push popped items back onto the head of the Redis list in original order
    await queueRedis.lpush(listKey, ...[...rawItems].reverse()).catch((requeueErr) => {
      logger.error({ err: requeueErr, count: rawItems.length }, "Failed re-queuing analytics batch after DB error");
    });
    throw error;
  }
}

export async function recordLiteReferralSignup(
  db: Database,
  rawSlug: string,
  now: Date = new Date(),
  callerWorkspaceId?: string
): Promise<string | null> {
  const normalized = rawSlug.trim().toLowerCase();
  if (!normalized) return null;

  const [target] = await db
    .select({
      profile: {
        id: profiles.id,
        slug: profiles.slug,
        isSuspended: profiles.isSuspended,
      },
      workspace: workspaces,
    })
    .from(profiles)
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .where(eq(profiles.slug, normalized))
    .limit(1);

  if (!target) {
    return null;
  }

  // Reject self-referral, suspended/prospect profiles, or Full-access profiles (Lite badge only appears in Lite mode)
  if (
    target.profile.isSuspended ||
    target.workspace.subscriptionStatus === "PROSPECT" ||
    (callerWorkspaceId && target.workspace.id === callerWorkspaceId) ||
    isWorkspaceFullAccess(target.workspace, now)
  ) {
    return null;
  }

  await ensurePartitionForUtcDate(db, now);

  await db.transaction(async (tx) => {
    await tx.execute(sql`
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
      VALUES (${target.profile.id}::uuid, 'LITE_REFERRAL'::analytics_event_type, NULL, 'LITE'::analytics_page_mode, 'direct', NULL, 'desktop', ${now})
    `);

    const bucketHour = truncateToUtcHour(now);
    await tx
      .insert(analyticsHourlyRollups)
      .values({
        profileId: target.profile.id,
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
  });

  return target.profile.slug;
}

export interface DailyAnalyticsPoint {
  date: string;
  views: number;
  clicks: number;
  shortlinkClicks: number;
  qrScans: number;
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
    shortlinkClicks: number;
    qrScans: number;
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

function computeLocalStartUtc(earliestLocalDateKey: string, timezone: string, fallback: Date): Date {
  // Parse YYYY-MM-DD and resolve 00:00:00 in `timezone` into a UTC Date
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(earliestLocalDateKey);
  if (!match) return fallback;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const approxUtc = Date.UTC(year, month - 1, day, 0, 0, 0);

  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(new Date(approxUtc));
    const getPart = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
    const tzEquivalentUtc = Date.UTC(
      getPart("year"),
      getPart("month") - 1,
      getPart("day"),
      getPart("hour") % 24,
      getPart("minute"),
      getPart("second")
    );
    const offsetMs = tzEquivalentUtc - approxUtc;
    return truncateToUtcHour(new Date(approxUtc - offsetMs));
  } catch {
    return fallback;
  }
}

export async function getProfileAnalytics(input: {
  db?: Database;
  profileId: string;
  timezone: string;
  days: number;
  isLite: boolean;
  now?: Date;
}): Promise<ProfileAnalyticsOverview> {
  const env = getEnv();
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();
  const safeTz = sanitizeTimezone(input.timezone);
  const localDateKeys = buildLocalDateKeys(input.days, safeTz, now);
  const fallbackSince = new Date(now.getTime() - input.days * DAY_MS);
  const since =
    localDateKeys.length > 0
      ? computeLocalStartUtc(localDateKeys[0], safeTz, fallbackSince)
      : fallbackSince;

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
  let shortlinkClicks = 0;
  let qrScans = 0;
  for (const row of totalsRows) {
    if (row.eventType === "VIEW") views = Number(row.total);
    else if (row.eventType === "CLICK") clicks = Number(row.total);
    else if (row.eventType === "LITE_REFERRAL") liteReferrals = Number(row.total);
    else if (row.eventType === "SHORTLINK_CLICK") shortlinkClicks = Number(row.total);
    else if (row.eventType === "QR_SCAN") qrScans = Number(row.total);
  }

  const ctr = views > 0 ? Math.round((clicks / views) * 1000) / 10 : 0;

  if (input.isLite) {
    return {
      locked: true,
      timezone: safeTz,
      days: input.days,
      totals: { views, clicks, ctr, liteReferrals, shortlinkClicks, qrScans },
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

  const byDay = new Map<
    string,
    { views: number; clicks: number; shortlinkClicks: number; qrScans: number }
  >();
  for (const key of localDateKeys) {
    byDay.set(key, { views: 0, clicks: 0, shortlinkClicks: 0, qrScans: 0 });
  }
  for (const row of dailyRows) {
    const bucket = byDay.get(row.localDate);
    if (!bucket) continue;
    if (row.eventType === "VIEW") bucket.views += Number(row.total);
    else if (row.eventType === "CLICK") bucket.clicks += Number(row.total);
    else if (row.eventType === "SHORTLINK_CLICK") bucket.shortlinkClicks += Number(row.total);
    else if (row.eventType === "QR_SCAN") bucket.qrScans += Number(row.total);
  }

  const dailySeries = Array.from(byDay.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, counts]) => ({
      date,
      views: counts.views,
      clicks: counts.clicks,
      shortlinkClicks: counts.shortlinkClicks,
      qrScans: counts.qrScans,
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
    .limit(env.ANALYTICS_TOP_LINKS_LIMIT);

  const validBlockIds = clickRows
    .map((r) => r.blockKey)
    .filter((k) => /^[0-9a-f-]{36}$/i.test(k));

  const blockMetaMap = new Map<string, { title: string; url: string | null }>();
  if (validBlockIds.length > 0) {
    // Strictly scope block metadata lookup to input.profileId (prevents cross-tenant IDOR via forged beacon blockId)
    // and redact destination URLs for gated blocks.
    const blockRows = await db
      .select({
        id: blocks.id,
        title: blocks.title,
        url: blocks.url,
        gateConfig: blocks.gateConfig,
      })
      .from(blocks)
      .where(
        and(
          eq(blocks.profileId, input.profileId),
          inArray(blocks.id, validBlockIds)
        )
      );
    for (const b of blockRows) {
      const isGated = Boolean(b.gateConfig);
      blockMetaMap.set(b.id, {
        title: b.title || (isGated ? "Gated link" : b.url) || "Untitled link",
        url: isGated ? null : b.url,
      });
    }
  }

  const topLinks: TopLinkMetric[] = [];
  for (const blockId of validBlockIds) {
    const row = clickRows.find((r) => r.blockKey === blockId);
    const meta = blockMetaMap.get(blockId);
    if (!meta) {
      // Do not expose unowned / spoofed block UUIDs that never belonged to this profile
      continue;
    }
    topLinks.push({
      blockId,
      title: meta.title,
      url: meta.url,
      clicks: Number(row?.total ?? 0),
    });
  }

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
    .limit(env.ANALYTICS_TOP_REFERRERS_LIMIT);

  const topReferrers: TopReferrerMetric[] = referrerRows.map((r) => ({
    referrerHost: r.referrerHost,
    views: Number(r.total),
  }));

  return {
    locked: false,
    timezone: safeTz,
    days: input.days,
    totals: { views, clicks, ctr, liteReferrals, shortlinkClicks, qrScans },
    dailySeries,
    topLinks,
    topReferrers,
  };
}
