import { and, eq, gt } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { linkScans } from "@/db/schema";
import { logger } from "@/lib/logger";
import { sha256Hex } from "./crypto";

export type LinkVerdict = "SAFE" | "MALICIOUS" | "UNWANTED" | "SOCIAL_ENGINEERING" | "UNKNOWN";

const WEB_RISK_THREAT_TYPES = [
  "MALWARE",
  "SOCIAL_ENGINEERING",
  "UNWANTED_SOFTWARE",
] as const;

export function normalizeUrlForScan(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http and https URLs can be scanned");
  }
  parsed.hash = "";
  return parsed.toString();
}

export function isUnsafeVerdict(verdict: LinkVerdict): boolean {
  return verdict === "MALICIOUS" || verdict === "SOCIAL_ENGINEERING" || verdict === "UNWANTED";
}

export function mapThreatTypesToVerdict(threatTypes: string[]): LinkVerdict {
  if (threatTypes.includes("SOCIAL_ENGINEERING")) {
    return "SOCIAL_ENGINEERING";
  }
  if (threatTypes.includes("MALWARE")) {
    return "MALICIOUS";
  }
  if (threatTypes.includes("UNWANTED_SOFTWARE")) {
    return "UNWANTED";
  }
  return "SAFE";
}

export interface ScanUrlOptions {
  apiKey?: string;
  apiUrl?: string;
  cacheTtlSeconds?: number;
  forceRefresh?: boolean;
  db?: Database;
  fetcher?: typeof fetch;
}

export interface ScanUrlResult {
  normalizedUrl: string;
  urlHash: string;
  verdict: LinkVerdict;
  threatTypes: string[];
  cached: boolean;
}

export async function scanOutboundUrl(
  rawUrl: string,
  options: ScanUrlOptions = {}
): Promise<ScanUrlResult> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const fetcher = options.fetcher ?? fetch;
  const apiKey = options.apiKey ?? env.WEB_RISK_API_KEY;
  const apiUrl = options.apiUrl ?? env.WEB_RISK_API_URL;
  const cacheTtlSeconds = options.cacheTtlSeconds ?? env.WEB_RISK_CACHE_TTL_SECONDS;

  const normalizedUrl = normalizeUrlForScan(rawUrl);
  const urlHash = sha256Hex(normalizedUrl);
  const now = new Date();

  if (!options.forceRefresh) {
    const [cached] = await db
      .select()
      .from(linkScans)
      .where(and(eq(linkScans.urlHash, urlHash), gt(linkScans.expiresAt, now)))
      .limit(1);

    if (cached) {
      return {
        normalizedUrl,
        urlHash,
        verdict: cached.verdict,
        threatTypes: cached.threatTypes,
        cached: true,
      };
    }
  }

  let verdict: LinkVerdict = "UNKNOWN";
  let threatTypes: string[] = [];

  if (!apiKey) {
    logger.warn({ urlHash }, "WEB_RISK_API_KEY not configured; recording UNKNOWN link scan verdict");
  } else {
    const requestUrl = new URL(apiUrl);
    for (const threat of WEB_RISK_THREAT_TYPES) {
      requestUrl.searchParams.append("threatTypes", threat);
    }
    requestUrl.searchParams.set("uri", normalizedUrl);

    try {
      const response = await fetcher(requestUrl.toString(), {
        method: "GET",
        headers: {
          "X-Goog-Api-Key": apiKey,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(env.WEB_RISK_TIMEOUT_MS),
      });

      if (response.ok) {
        const body = (await response.json()) as {
          threat?: { threatTypes?: string[] };
        };
        threatTypes = Array.isArray(body.threat?.threatTypes) ? body.threat.threatTypes : [];
        verdict = mapThreatTypesToVerdict(threatTypes);
      } else {
        logger.error(
          { status: response.status, urlHash },
          "Google Web Risk API lookup returned non-OK status"
        );
        verdict = "UNKNOWN";
      }
    } catch (error) {
      logger.error({ err: error, urlHash }, "Google Web Risk API request failed or timed out");
      verdict = "UNKNOWN";
    }
  }

  const effectiveTtlSeconds =
    verdict === "UNKNOWN"
      ? Math.min(cacheTtlSeconds, env.WEB_RISK_UNKNOWN_CACHE_TTL_SECONDS)
      : cacheTtlSeconds;
  const expiresAt = new Date(now.getTime() + effectiveTtlSeconds * 1000);

  await db
    .insert(linkScans)
    .values({
      urlHash,
      normalizedUrl,
      verdict,
      threatTypes,
      scannedAt: now,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: linkScans.urlHash,
      set: {
        normalizedUrl,
        verdict,
        threatTypes,
        scannedAt: now,
        expiresAt,
      },
    });

  return {
    normalizedUrl,
    urlHash,
    verdict,
    threatTypes,
    cached: false,
  };
}
