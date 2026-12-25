import { randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import type Redis from "ioredis";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { customDomains, reservedSlugs, shortLinks, workspaces } from "@/db/schema";
import { enqueueServerAnalyticsEvent } from "@/lib/analytics/beacon";
import { logger } from "@/lib/logger";
import { renderUnavailableHtml } from "@/lib/renderer/html";
import { isUnsafeVerdict, scanOutboundUrl } from "@/lib/trust/web-risk";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";

const CODE_CHARSET = "abcdefghjkmnpqrstuvwxyz23456789";
const CODE_PATTERN = /^[a-z0-9][a-z0-9_-]*[a-z0-9]$/;

export function generateRandomShortCode(length = 7): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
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

  if (!CODE_PATTERN.test(normalized)) {
    throw new Error(
      "Short code may contain only lowercase letters, numbers, hyphens, and underscores."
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
    return `https://${customHostname.toLowerCase()}/${encodeURIComponent(code)}`;
  }
  return `${env.PUBLIC_URL.replace(/\/$/, "")}/s/${encodeURIComponent(code)}`;
}

/**
 * Handles GET /s/[code] (platform shortlink) or GET /<code> on a custom SHORTLINK domain.
 * - Rejects unsafe Web Risk verdicts with 451 unavailable page.
 * - Continues redirecting in LITE mode per v1.1 §2.4 so printed cards/links never break.
 * - Increments click_count and enqueues SHORTLINK_CLICK into Redis analytics pipeline.
 */
export async function handleShortLinkRedirect(
  request: Request,
  rawCode: string,
  options: {
    domainId?: string | null;
    db?: Database;
    now?: Date;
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
    })
    .from(shortLinks)
    .innerJoin(workspaces, eq(workspaces.id, shortLinks.workspaceId))
    .where(and(domainCondition, eq(shortLinks.code, code), eq(shortLinks.isActive, true)))
    .limit(1);

  if (!record || record.workspace.subscriptionStatus === "PROSPECT") {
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

  // Increment counter and enqueue analytics event (non-fatal if Redis hiccups)
  await db
    .update(shortLinks)
    .set({
      clickCount: sql`${shortLinks.clickCount} + 1`,
      updatedAt: now,
    })
    .where(eq(shortLinks.id, record.link.id));

  if (record.link.profileId) {
    const pageMode = isWorkspaceFullAccess(record.workspace, now) ? "FULL" : "LITE";
    await enqueueServerAnalyticsEvent({
      profileId: record.link.profileId,
      eventType: "SHORTLINK_CLICK",
      targetId: record.link.id,
      pageMode,
      headers: request.headers,
      now,
      queueRedis: options.queueRedis,
      listKey: options.analyticsListKey,
    }).catch((err) => {
      logger.warn({ err, shortLinkId: record.link.id }, "Shortlink analytics enqueue failed");
    });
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
 * Nightly worker task: re-scans active shortlink destinations against Web Risk
 * and updates `lastVerdict` so newly compromised destinations are blocked automatically.
 */
export async function rescanActiveShortLinks(
  options: { db?: Database; limit?: number } = {}
): Promise<{ scanned: number; flagged: number }> {
  const db = options.db ?? getDb();
  const activeRows = await db
    .select({
      id: shortLinks.id,
      destinationUrl: shortLinks.destinationUrl,
      lastVerdict: shortLinks.lastVerdict,
    })
    .from(shortLinks)
    .where(eq(shortLinks.isActive, true))
    .limit(options.limit ?? 500);

  let scanned = 0;
  let flagged = 0;

  for (const row of activeRows) {
    try {
      const result = await scanOutboundUrl(row.destinationUrl, { db });
      scanned += 1;
      if (result.verdict !== row.lastVerdict) {
        await db
          .update(shortLinks)
          .set({ lastVerdict: result.verdict, updatedAt: new Date() })
          .where(eq(shortLinks.id, row.id));
      }
      if (isUnsafeVerdict(result.verdict)) {
        flagged += 1;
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
