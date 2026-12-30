import { randomBytes } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type Redis from "ioredis";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import {
  customDomains,
  profiles,
  reservedSlugs,
  shortLinks,
  users,
  workspaces,
} from "@/db/schema";
import {
  enqueueServerAnalyticsEvent,
  shouldCountServerRedirectHit,
} from "@/lib/analytics/beacon";
import { stripPortAndNormalizeHost } from "@/lib/domains/cloudflare-saas";
import { logger } from "@/lib/logger";
import { renderUnavailableHtml } from "@/lib/renderer/html";
import {
  evaluateContentRules,
  queueProfileForSafetyReview,
} from "@/lib/trust/content-rules";
import { isUnsafeVerdict, scanOutboundUrl } from "@/lib/trust/web-risk";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";

const CODE_CHARSET = "abcdefghjkmnpqrstuvwxyz23456789";
const CODE_PATTERN = /^[a-z0-9][a-z0-9_-]*[a-z0-9]$/;
const REPEATED_SEPARATOR_PATTERN = /[-_]{2,}/;

export function generateRandomShortCode(length?: number): string {
  const targetLen = length ?? getEnv().SHORTLINK_DEFAULT_CODE_LENGTH;
  const bytes = randomBytes(targetLen);
  let out = "";
  for (let i = 0; i < targetLen; i++) {
    out += CODE_CHARSET[bytes[i] % CODE_CHARSET.length];
  }
  return out;
}

export async function normalizeAndValidateShortCode(
  rawCode: string,
  options: { db?: Database; checkReserved?: boolean } = {}
): Promise<string> {
  const env = getEnv();
  const normalized = rawCode.trim().toLowerCase();

  if (
    normalized.length < env.SHORTLINK_CODE_MIN_LENGTH ||
    normalized.length > env.SHORTLINK_CODE_MAX_LENGTH
  ) {
    throw new Error(
      `Short code must be between ${env.SHORTLINK_CODE_MIN_LENGTH} and ${env.SHORTLINK_CODE_MAX_LENGTH} characters.`
    );
  }

  if (!CODE_PATTERN.test(normalized) || REPEATED_SEPARATOR_PATTERN.test(normalized)) {
    throw new Error(
      "Short code may contain only lowercase letters, numbers, single hyphens, and underscores."
    );
  }

  if (options.checkReserved !== false) {
    const db = options.db ?? getDb();
    const [reserved] = await db
      .select({ slug: reservedSlugs.slug })
      .from(reservedSlugs)
      .where(eq(reservedSlugs.slug, normalized))
      .limit(1);
    if (reserved) {
      throw new Error("That short code is reserved. Choose another code.");
    }
  }

  return normalized;
}

export function buildShortLinkPublicUrl(
  code: string,
  customHostname?: string | null
): string {
  const env = getEnv();
  if (customHostname) {
    const host = customHostname.toLowerCase();
    const protocol =
      host === "localhost" || host.startsWith("localhost:") || host.endsWith(".localhost")
        ? "http:"
        : "https:";
    return `${protocol}//${host}/${encodeURIComponent(code)}`;
  }
  return `${env.PUBLIC_URL.replace(/\/$/, "")}/s/${encodeURIComponent(code)}`;
}

/**
 * Rejects self-referential redirect loops (/s/*, /q/*, or custom SHORTLINK domains)
 * and Trust & Safety content-rule violations on shortlink & QR destination URLs.
 */
export async function assertSafeRedirectDestination(input: {
  destinationUrl: string;
  title?: string;
  db?: Database;
  allowSelfShortlinkUrl?: boolean;
}): Promise<void> {
  const env = getEnv();
  const db = input.db ?? getDb();
  let parsed: URL;
  try {
    parsed = new URL(input.destinationUrl.trim());
  } catch {
    throw new Error("Destination URL is invalid.");
  }

  const targetHost = stripPortAndNormalizeHost(parsed.host);
  const platformHosts = new Set<string>(
    [
      stripPortAndNormalizeHost(env.PUBLIC_HOST),
      stripPortAndNormalizeHost(env.APP_HOST),
      (() => {
        try {
          return stripPortAndNormalizeHost(new URL(env.PUBLIC_URL).host);
        } catch {
          return null;
        }
      })(),
      (() => {
        try {
          return stripPortAndNormalizeHost(new URL(env.APP_URL).host);
        } catch {
          return null;
        }
      })(),
    ].filter((host): host is string => Boolean(host))
  );
  const pathLower = parsed.pathname.toLowerCase();

  if (!input.allowSelfShortlinkUrl) {
    if (
      targetHost &&
      platformHosts.has(targetHost) &&
      (pathLower.startsWith("/s/") || pathLower.startsWith("/q/"))
    ) {
      throw new Error(
        "Destination URL cannot point to another platform shortlink or dynamic QR redirect."
      );
    }

    const [customShortDomain] = await db
      .select({ id: customDomains.id, targetType: customDomains.targetType })
      .from(customDomains)
      .where(eq(customDomains.hostname, targetHost))
      .limit(1);

    if (customShortDomain?.targetType === "SHORTLINK") {
      throw new Error(
        "Destination URL cannot point to a custom shortlink domain (redirect loops are blocked)."
      );
    }
  }

  const contentCheck = evaluateContentRules({
    urls: [input.destinationUrl],
    texts: input.title ? [input.title] : [],
  });
  if (contentCheck.flagged) {
    throw new Error(`Destination failed content safety checks: ${contentCheck.reasons[0]}`);
  }
}

/**
 * Handles GET /s/[code] (platform shortlink) or GET /<code> on a custom SHORTLINK domain.
 * - Rejects soft-deleted owners and unsafe Web Risk verdicts.
 * - Continues redirecting in LITE mode per v1.1 §2.4 so printed cards/links never break.
 * - Applies bot filtering + 30-min Redis dedup before incrementing click_count or enqueueing analytics.
 */
export async function handleShortLinkRedirect(
  request: Request,
  rawCode: string,
  options: {
    domainId?: string | null;
    db?: Database;
    now?: Date;
    cacheRedis?: Redis;
    queueRedis?: Redis;
    analyticsListKey?: string;
  } = {}
): Promise<Response> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const code = rawCode.trim().toLowerCase();

  if (!code || code.length > env.SHORTLINK_CODE_MAX_LENGTH) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store",
      },
    });
  }

  const domainCondition = options.domainId
    ? eq(shortLinks.domainId, options.domainId)
    : isNull(shortLinks.domainId);

  const [record] = await db
    .select({
      link: shortLinks,
      workspace: workspaces,
      ownerDeletedAt: users.deletedAt,
    })
    .from(shortLinks)
    .innerJoin(workspaces, eq(workspaces.id, shortLinks.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(and(domainCondition, eq(shortLinks.code, code), eq(shortLinks.isActive, true)))
    .limit(1);

  if (
    !record ||
    record.ownerDeletedAt ||
    record.workspace.subscriptionStatus === "PROSPECT"
  ) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store",
      },
    });
  }

  if (isUnsafeVerdict(record.link.lastVerdict)) {
    return new Response(renderUnavailableHtml(env.APP_NAME), {
      status: 451,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  }

  // Filter bots & 30-min bursts before writing counter / pushing analytics
  const shouldCount = await shouldCountServerRedirectHit({
    eventType: "SHORTLINK_CLICK",
    targetKey: record.link.id,
    headers: request.headers,
    now,
    cacheRedis: options.cacheRedis,
  });

  if (shouldCount) {
    await db
      .update(shortLinks)
      .set({
        clickCount: sql`${shortLinks.clickCount} + 1`,
        updatedAt: now,
      })
      .where(eq(shortLinks.id, record.link.id));

    let analyticsProfileId = record.link.profileId;
    if (!analyticsProfileId) {
      const [primaryProfile] = await db
        .select({ id: profiles.id })
        .from(profiles)
        .where(eq(profiles.workspaceId, record.workspace.id))
        .orderBy(asc(profiles.createdAt))
        .limit(1);
      analyticsProfileId = primaryProfile?.id ?? null;
    }

    if (analyticsProfileId) {
      const pageMode = isWorkspaceFullAccess(record.workspace, now) ? "FULL" : "LITE";
      await enqueueServerAnalyticsEvent({
        profileId: analyticsProfileId,
        eventType: "SHORTLINK_CLICK",
        targetId: record.link.id,
        pageMode,
        headers: request.headers,
        now,
        cacheRedis: options.cacheRedis,
        queueRedis: options.queueRedis,
        listKey: options.analyticsListKey,
        alreadyDeduplicated: true,
      }).catch((err) => {
        logger.warn({ err, shortLinkId: record.link.id }, "Shortlink analytics enqueue failed");
      });
    }
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: record.link.destinationUrl,
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

/**
 * Nightly worker task: re-scans oldest active shortlink destinations against Web Risk,
 * updates `lastVerdict` + `updatedAt` so batches rotate fairly, and queues safety review on unsafe hits.
 */
export async function rescanActiveShortLinks(
  options: { db?: Database; limit?: number } = {}
): Promise<{ scanned: number; flagged: number }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const activeRows = await db
    .select({
      id: shortLinks.id,
      profileId: shortLinks.profileId,
      code: shortLinks.code,
      destinationUrl: shortLinks.destinationUrl,
      lastVerdict: shortLinks.lastVerdict,
      profileSlug: profiles.slug,
    })
    .from(shortLinks)
    .leftJoin(profiles, eq(profiles.id, shortLinks.profileId))
    .where(eq(shortLinks.isActive, true))
    .orderBy(asc(shortLinks.updatedAt))
    .limit(options.limit ?? env.SHORTLINK_RESCAN_BATCH_SIZE);

  let scanned = 0;
  let flagged = 0;

  for (const row of activeRows) {
    try {
      const result = await scanOutboundUrl(row.destinationUrl, {
        db,
        forceRefresh: true,
      });
      scanned += 1;
      await db
        .update(shortLinks)
        .set({ lastVerdict: result.verdict, updatedAt: new Date() })
        .where(eq(shortLinks.id, row.id));

      if (isUnsafeVerdict(result.verdict)) {
        flagged += 1;
        if (row.profileId && row.profileSlug && !isUnsafeVerdict(row.lastVerdict)) {
          await queueProfileForSafetyReview({
            profileId: row.profileId,
            slug: row.profileSlug,
            reason: `shortlink_webrisk_${result.verdict.toLowerCase()}`,
            details: `Shortlink /s/${row.code} destination ${row.destinationUrl} flagged as ${result.verdict}`,
            db,
            notifyAdmin: true,
          }).catch((err) => {
            logger.warn({ err, shortLinkId: row.id }, "Could not queue shortlink safety review");
          });
        }
      }
    } catch (error) {
      logger.warn({ err: error, shortLinkId: row.id }, "Failed to rescan shortlink URL");
    }
  }

  if (scanned > 0) {
    logger.info({ scanned, flagged }, "Completed active shortlinks Web Risk rescan");
  }
  return { scanned, flagged };
}

export async function getDomainHostnameMap(
  db: Database,
  workspaceId: string
): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: customDomains.id, hostname: customDomains.hostname })
    .from(customDomains)
    .where(eq(customDomains.workspaceId, workspaceId));
  return new Map(rows.map((r) => [r.id, r.hostname.toLowerCase()]));
}
