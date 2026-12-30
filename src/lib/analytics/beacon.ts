import type Redis from "ioredis";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { getCacheRedis, getQueueRedis } from "@/lib/redis";
import { extractClientIp, hashIpDaily, sha256Hex } from "@/lib/trust/crypto";
import rawBotUserAgents from "../../../data/bot-user-agents.json";

const BOT_PATTERNS: string[] = z
  .array(z.string().min(1))
  .parse(rawBotUserAgents)
  .map((p) => p.toLowerCase());

export function getBotUserAgentPatterns(): string[] {
  return BOT_PATTERNS;
}

export function isBotUserAgent(userAgent: string | null | undefined): boolean {
  if (!userAgent || userAgent.trim().length === 0) {
    return true;
  }
  const lower = userAgent.toLowerCase();
  return getBotUserAgentPatterns().some((pattern) => lower.includes(pattern));
}

export function classifyDeviceType(userAgent: string): "mobile" | "tablet" | "desktop" {
  const lower = userAgent.toLowerCase();
  if (lower.includes("ipad") || lower.includes("tablet")) {
    return "tablet";
  }
  if (lower.includes("mobi") || lower.includes("android") || lower.includes("iphone")) {
    return "mobile";
  }
  return "desktop";
}

export function normalizeReferrerHost(rawReferrer: string | null | undefined): string {
  if (!rawReferrer || rawReferrer.trim().length === 0) {
    return "direct";
  }
  const env = getEnv();
  try {
    const parsed = new URL(rawReferrer.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "direct";
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const selfHosts = new Set([
      env.PUBLIC_HOST.toLowerCase().replace(/^www\./, ""),
      env.APP_HOST.toLowerCase().replace(/^www\./, ""),
      "localhost",
      "127.0.0.1",
    ]);
    if (!host || selfHosts.has(host)) {
      return "direct";
    }
    return host.slice(0, 120);
  } catch {
    return "direct";
  }
}

export const beaconPayloadSchema = z.object({
  p: z.string().uuid(),
  t: z.enum(["v", "c", "VIEW", "CLICK"]),
  b: z.string().uuid().optional().nullable(),
  m: z.enum(["F", "L", "FULL", "LITE"]).optional().default("F"),
  r: z.string().max(512).optional().nullable(),
});

export type AnalyticsEventKind =
  | "VIEW"
  | "CLICK"
  | "LITE_REFERRAL"
  | "SHORTLINK_CLICK"
  | "QR_SCAN";

export interface QueuedAnalyticsEvent {
  profileId: string;
  eventType: AnalyticsEventKind;
  blockId: string | null;
  pageMode: "FULL" | "LITE";
  referrerHost: string;
  countryCode: string | null;
  deviceType: "mobile" | "tablet" | "desktop";
  occurredAt: string;
}

export interface IngestBeaconResult {
  accepted: boolean;
  reason?: "invalid_payload" | "bot" | "deduplicated";
}

/**
 * Lean beacon ingestion (Plan v3 §7):
 * - Zero auth, zero DB, zero cookies
 * - Bot filtering by UA against data/bot-user-agents.json
 * - 30-min deduplication on (dailySaltedIpHash, uaHash, profileId, eventType, blockId)
 * - No raw IPs stored anywhere
 * - Enqueues directly into redis-queue list for 5-second bulk worker flush
 */
export async function ingestAnalyticsBeacon(input: {
  rawPayload: unknown;
  headers: Headers;
  now?: Date;
  cacheRedis?: Redis;
  queueRedis?: Redis;
}): Promise<IngestBeaconResult> {
  const parsed = beaconPayloadSchema.safeParse(input.rawPayload);
  if (!parsed.success) {
    return { accepted: false, reason: "invalid_payload" };
  }

  const userAgent = input.headers.get("user-agent") ?? "";
  if (isBotUserAgent(userAgent)) {
    return { accepted: false, reason: "bot" };
  }

  const env = getEnv();
  const now = input.now ?? new Date();
  const eventType =
    parsed.data.t === "c" || parsed.data.t === "CLICK" ? "CLICK" : "VIEW";
  const blockId = eventType === "CLICK" ? (parsed.data.b ?? null) : null;
  const pageMode =
    parsed.data.m === "L" || parsed.data.m === "LITE" ? "LITE" : "FULL";

  const clientIp = extractClientIp(input.headers);
  const dailyIpHash = hashIpDaily(clientIp, env.BETTER_AUTH_SECRET, now);
  const uaHash = sha256Hex(userAgent).slice(0, 24);
  const dedupKey = `analytics:dedup:${dailyIpHash}:${uaHash}:${parsed.data.p}:${eventType}:${blockId ?? "_"}`;

  const cacheRedis = input.cacheRedis ?? getCacheRedis();
  const acquired = await cacheRedis.set(
    dedupKey,
    "1",
    "EX",
    env.ANALYTICS_DEDUP_TTL_SECONDS,
    "NX"
  );

  if (acquired !== "OK") {
    return { accepted: false, reason: "deduplicated" };
  }

  const rawCountry = input.headers.get("cf-ipcountry")?.trim().toUpperCase() ?? null;
  const countryCode =
    rawCountry && /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== "XX"
      ? rawCountry
      : null;

  const event: QueuedAnalyticsEvent = {
    profileId: parsed.data.p,
    eventType,
    blockId,
    pageMode,
    referrerHost: normalizeReferrerHost(parsed.data.r),
    countryCode,
    deviceType: classifyDeviceType(userAgent),
    occurredAt: now.toISOString(),
  };

  const queueRedis = input.queueRedis ?? getQueueRedis();
  await queueRedis.rpush(env.ANALYTICS_REDIS_LIST_KEY, JSON.stringify(event));

  return { accepted: true };
}

/**
 * Shared bot-filter + 30-min Redis dedup gate for server-side redirects (/s/[code] and /q/[code]).
 * Ensures empty/crawler UAs and repeated reload bursts neither inflate click/scan counters
 * nor flood the analytics queue.
 */
export async function shouldCountServerRedirectHit(input: {
  eventType: "SHORTLINK_CLICK" | "QR_SCAN";
  targetKey: string;
  headers: Headers;
  now?: Date;
  cacheRedis?: Redis;
}): Promise<boolean> {
  const userAgent = input.headers.get("user-agent") ?? "";
  if (isBotUserAgent(userAgent)) {
    return false;
  }

  const env = getEnv();
  const now = input.now ?? new Date();
  const clientIp = extractClientIp(input.headers);
  const dailyIpHash = hashIpDaily(clientIp, env.BETTER_AUTH_SECRET, now);
  const uaHash = sha256Hex(userAgent).slice(0, 24);
  const dedupKey = `analytics:dedup:${dailyIpHash}:${uaHash}:${input.eventType}:${input.targetKey}`;

  const cacheRedis = input.cacheRedis ?? getCacheRedis();
  const acquired = await cacheRedis
    .set(dedupKey, "1", "EX", env.ANALYTICS_DEDUP_TTL_SECONDS, "NX")
    .catch(() => "OK");

  return acquired === "OK";
}

/**
 * Server-side analytics enqueue for SHORTLINK_CLICK and QR_SCAN redirects.
 * Bot-filtered, 30-min deduplicated, zero cookies, non-blocking Redis list push for 5-second worker flush.
 */
export async function enqueueServerAnalyticsEvent(input: {
  profileId: string;
  eventType: "SHORTLINK_CLICK" | "QR_SCAN";
  targetId?: string | null;
  pageMode: "FULL" | "LITE";
  headers: Headers;
  now?: Date;
  cacheRedis?: Redis;
  queueRedis?: Redis;
  listKey?: string;
  alreadyDeduplicated?: boolean;
}): Promise<boolean> {
  const userAgent = input.headers.get("user-agent") ?? "";
  const now = input.now ?? new Date();

  if (!input.alreadyDeduplicated) {
    const allowed = await shouldCountServerRedirectHit({
      eventType: input.eventType,
      targetKey: input.targetId ?? input.profileId,
      headers: input.headers,
      now,
      cacheRedis: input.cacheRedis,
    });
    if (!allowed) {
      return false;
    }
  } else if (isBotUserAgent(userAgent)) {
    return false;
  }

  const env = getEnv();
  const rawCountry = input.headers.get("cf-ipcountry")?.trim().toUpperCase() ?? null;
  const countryCode =
    rawCountry && /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== "XX"
      ? rawCountry
      : null;

  const event: QueuedAnalyticsEvent = {
    profileId: input.profileId,
    eventType: input.eventType,
    blockId: input.targetId ?? null,
    pageMode: input.pageMode,
    referrerHost: normalizeReferrerHost(input.headers.get("referer")),
    countryCode,
    deviceType: classifyDeviceType(userAgent),
    occurredAt: now.toISOString(),
  };

  const queueRedis = input.queueRedis ?? getQueueRedis();
  await queueRedis.rpush(input.listKey ?? env.ANALYTICS_REDIS_LIST_KEY, JSON.stringify(event));
  return true;
}

