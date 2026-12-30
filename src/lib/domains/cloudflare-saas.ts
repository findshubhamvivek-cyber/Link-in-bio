import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type Redis from "ioredis";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { customDomains } from "@/db/schema";
import { markDomainDirty } from "@/lib/cache/purge-batcher";
import { logger } from "@/lib/logger";
import { getCacheRedis } from "@/lib/redis";
import { matchesSlugWatchlist } from "@/lib/trust/slug";

const DOMAIN_CACHE_PREFIX = "cd:";
const NEGATIVE_SENTINEL = "__NONE__";

const IPV4_REGEX = /^\d{1,3}(\.\d{1,3}){3}$/;
const LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_REGEX = /^[a-z]{2,63}$/;
const BLOCKED_TLDS = new Set(["localhost", "local", "internal", "lan", "arpa", "invalid", "test"]);

export interface CachedCustomDomain {
  id: string;
  workspaceId: string;
  profileId: string | null;
  hostname: string;
  targetType: "PROFILE" | "SHORTLINK";
  status: "PENDING_DNS" | "PENDING_SSL" | "ACTIVE" | "FAILED";
}

export interface CloudflareCustomHostnameResult {
  cfHostnameId: string | null;
  status: "PENDING_DNS" | "PENDING_SSL" | "ACTIVE" | "FAILED";
  sslStatus: string;
  txtName: string | null;
  txtValue: string | null;
  lastError: string | null;
  configured: boolean;
}

export function stripPortAndNormalizeHost(raw: string | null | undefined): string {
  if (!raw) return "";
  // X-Forwarded-Host may contain comma-separated proxy hops; take the client-facing first host
  const first = raw.split(",")[0]?.trim().toLowerCase() ?? "";
  if (!first) return "";

  // Bracketed IPv6 literal with optional port: [::1]:3000 -> [::1]
  if (first.startsWith("[")) {
    const closeIdx = first.indexOf("]");
    if (closeIdx !== -1) {
      return first.slice(0, closeIdx + 1);
    }
    return first;
  }

  // Unbracketed IPv6 contains multiple colons — do not strip at first colon
  const firstColon = first.indexOf(":");
  const lastColon = first.lastIndexOf(":");
  const hostWithoutPort =
    firstColon !== -1 && firstColon === lastColon ? first.slice(0, firstColon) : first;

  return hostWithoutPort.trim().replace(/\.+$/, "");
}

export function getCnameTargetHost(): string {
  const env = getEnv();
  return stripPortAndNormalizeHost(env.CF_SAAS_FALLBACK_ORIGIN || env.PUBLIC_HOST);
}

/**
 * Validates and normalizes a creator custom domain hostname (RFC 1123 FQDN).
 * Blocks IPs, wildcards, punycode/IDN homoglyphs, localhost/internal TLDs,
 * platform/CDN hosts, and protected brand watchlist labels.
 */
export function normalizeAndValidateHostname(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    .replace(/:\d+$/, "")
    .replace(/\.+$/, "");

  if (!cleaned || cleaned.length > 253) {
    throw new Error("Enter a valid domain name (for example, links.yourdomain.com).");
  }
  if (cleaned.includes("*") || cleaned.includes(" ")) {
    throw new Error("Wildcard or malformed hostnames are not supported.");
  }
  if (IPV4_REGEX.test(cleaned) || cleaned.includes(":") || cleaned.startsWith("[")) {
    throw new Error("IP addresses cannot be added as custom domains.");
  }

  const labels = cleaned.split(".");
  if (labels.length < 2) {
    throw new Error("Domain must include a valid domain and TLD.");
  }
  for (const label of labels) {
    if (label.startsWith("xn--")) {
      throw new Error("Punycode (xn--) custom domains are not allowed.");
    }
    if (!LABEL_REGEX.test(label)) {
      throw new Error("Domain contains invalid characters or label boundaries.");
    }
  }
  const tld = labels[labels.length - 1];
  if (!TLD_REGEX.test(tld) || BLOCKED_TLDS.has(tld)) {
    throw new Error("Use a public domain name with a valid top-level domain.");
  }

  for (const label of labels.slice(0, -1)) {
    if (matchesSlugWatchlist(label)) {
      throw new Error("That domain matches a protected brand watchlist pattern.");
    }
  }

  const env = getEnv();
  let s3PublicHost = "";
  if (env.S3_PUBLIC_BASE_URL) {
    try {
      s3PublicHost = stripPortAndNormalizeHost(new URL(env.S3_PUBLIC_BASE_URL).hostname);
    } catch {
      s3PublicHost = "";
    }
  }

  const reservedHosts = [
    stripPortAndNormalizeHost(env.APP_HOST),
    stripPortAndNormalizeHost(env.PUBLIC_HOST),
    stripPortAndNormalizeHost(env.CF_SAAS_FALLBACK_ORIGIN),
    s3PublicHost,
  ].filter(Boolean);

  for (const reserved of reservedHosts) {
    if (cleaned === reserved || cleaned.endsWith(`.${reserved}`)) {
      throw new Error("Platform hostnames cannot be claimed as a custom domain.");
    }
  }

  return cleaned;
}

function mapCloudflareStatus(
  cfStatus: string | undefined,
  sslStatus: string | undefined
): "PENDING_DNS" | "PENDING_SSL" | "ACTIVE" | "FAILED" {
  const hStatus = (cfStatus ?? "").toLowerCase();
  const sStatus = (sslStatus ?? "").toLowerCase();

  if (
    hStatus === "blocked" ||
    hStatus === "moved" ||
    hStatus === "deleted" ||
    sStatus === "validation_timed_out" ||
    sStatus === "deleted"
  ) {
    return "FAILED";
  }

  if (hStatus === "active" && sStatus === "active") {
    return "ACTIVE";
  }

  if (
    hStatus === "active" ||
    sStatus === "pending_issuance" ||
    sStatus === "pending_deployment" ||
    sStatus === "pending_validation"
  ) {
    return "PENDING_SSL";
  }

  return "PENDING_DNS";
}

interface CfHostnameApiResponse {
  success?: boolean;
  errors?: Array<{ message?: string }>;
  result?: {
    id?: string;
    hostname?: string;
    status?: string;
    ownership_verification?: {
      type?: string;
      name?: string;
      value?: string;
    };
    verification_errors?: string[];
    ssl?: {
      status?: string;
      validation_records?: Array<{
        txt_name?: string;
        txt_value?: string;
      }>;
      validation_errors?: Array<{ message?: string }>;
    };
  };
}

function extractCfResult(
  payload: CfHostnameApiResponse,
  configured: boolean
): CloudflareCustomHostnameResult {
  const result = payload.result;
  const sslStatus = result?.ssl?.status ?? "initializing";
  const mappedStatus = mapCloudflareStatus(result?.status, sslStatus);

  const txtName =
    result?.ownership_verification?.name ??
    result?.ssl?.validation_records?.[0]?.txt_name ??
    null;
  const txtValue =
    result?.ownership_verification?.value ??
    result?.ssl?.validation_records?.[0]?.txt_value ??
    null;

  const verificationErr =
    result?.verification_errors?.[0] ??
    result?.ssl?.validation_errors?.[0]?.message ??
    null;

  return {
    cfHostnameId: result?.id ?? null,
    status: mappedStatus,
    sslStatus,
    txtName,
    txtValue,
    lastError: mappedStatus === "FAILED" ? (verificationErr ?? "DNS/SSL validation failed") : null,
    configured,
  };
}

export function isCloudflareSaasConfigured(options?: {
  zoneId?: string;
  apiToken?: string;
}): boolean {
  const env = getEnv();
  return Boolean((options?.zoneId ?? env.CF_ZONE_ID) && (options?.apiToken ?? env.CF_API_TOKEN));
}

export async function createCloudflareCustomHostname(
  hostname: string,
  options: {
    fetcher?: typeof fetch;
    zoneId?: string;
    apiToken?: string;
    apiBaseUrl?: string;
  } = {}
): Promise<CloudflareCustomHostnameResult> {
  const env = getEnv();
  const zoneId = options.zoneId ?? env.CF_ZONE_ID;
  const apiToken = options.apiToken ?? env.CF_API_TOKEN;
  const apiBaseUrl = (options.apiBaseUrl ?? env.CF_API_BASE_URL).replace(/\/$/, "");

  if (!zoneId || !apiToken) {
    return {
      cfHostnameId: null,
      status: "PENDING_DNS",
      sslStatus: "pending_configuration",
      txtName: `_cf-custom-hostname.${hostname}`,
      txtValue: null,
      lastError: null,
      configured: false,
    };
  }

  const fetcher = options.fetcher ?? fetch;
  const response = await fetcher(
    `${apiBaseUrl}/zones/${encodeURIComponent(zoneId)}/custom_hostnames`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        hostname,
        ssl: {
          method: "txt",
          type: "dv",
          settings: {
            min_tls_version: "1.2",
            http2: "on",
          },
        },
      }),
      signal: AbortSignal.timeout(env.CF_PURGE_TIMEOUT_MS),
    }
  );

  const json = (await response.json().catch(() => ({}))) as CfHostnameApiResponse;
  if (!response.ok || !json.success) {
    const errMsg = json.errors?.[0]?.message || `Cloudflare API returned ${response.status}`;
    throw new Error(errMsg);
  }

  return extractCfResult(json, true);
}

export async function getCloudflareCustomHostname(
  cfHostnameId: string,
  options: {
    fetcher?: typeof fetch;
    zoneId?: string;
    apiToken?: string;
    apiBaseUrl?: string;
  } = {}
): Promise<CloudflareCustomHostnameResult> {
  const env = getEnv();
  const zoneId = options.zoneId ?? env.CF_ZONE_ID;
  const apiToken = options.apiToken ?? env.CF_API_TOKEN;
  const apiBaseUrl = (options.apiBaseUrl ?? env.CF_API_BASE_URL).replace(/\/$/, "");

  if (!zoneId || !apiToken) {
    return {
      cfHostnameId,
      status: "PENDING_DNS",
      sslStatus: "pending_configuration",
      txtName: null,
      txtValue: null,
      lastError: null,
      configured: false,
    };
  }

  const fetcher = options.fetcher ?? fetch;
  const response = await fetcher(
    `${apiBaseUrl}/zones/${encodeURIComponent(zoneId)}/custom_hostnames/${encodeURIComponent(cfHostnameId)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiToken}`,
      },
      signal: AbortSignal.timeout(env.CF_PURGE_TIMEOUT_MS),
    }
  );

  const json = (await response.json().catch(() => ({}))) as CfHostnameApiResponse;
  if (!response.ok || !json.success) {
    const errMsg = json.errors?.[0]?.message || `Cloudflare API returned ${response.status}`;
    throw new Error(errMsg);
  }

  return extractCfResult(json, true);
}

export async function deleteCloudflareCustomHostname(
  cfHostnameId: string,
  options: {
    fetcher?: typeof fetch;
    zoneId?: string;
    apiToken?: string;
    apiBaseUrl?: string;
  } = {}
): Promise<boolean> {
  const env = getEnv();
  const zoneId = options.zoneId ?? env.CF_ZONE_ID;
  const apiToken = options.apiToken ?? env.CF_API_TOKEN;
  const apiBaseUrl = (options.apiBaseUrl ?? env.CF_API_BASE_URL).replace(/\/$/, "");

  if (!zoneId || !apiToken || !cfHostnameId) {
    return false;
  }

  const fetcher = options.fetcher ?? fetch;
  const response = await fetcher(
    `${apiBaseUrl}/zones/${encodeURIComponent(zoneId)}/custom_hostnames/${encodeURIComponent(cfHostnameId)}`,
    {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${apiToken}`,
      },
      signal: AbortSignal.timeout(env.CF_PURGE_TIMEOUT_MS),
    }
  );

  return response.ok || response.status === 404;
}

export async function invalidateCustomDomainCache(
  hostname: string,
  cacheRedis?: Redis
): Promise<void> {
  const normalized = stripPortAndNormalizeHost(hostname);
  if (!normalized) return;
  try {
    const redis = cacheRedis ?? getCacheRedis();
    await redis.del(`${DOMAIN_CACHE_PREFIX}${normalized}`);
  } catch (error) {
    logger.warn({ err: error, hostname: normalized }, "Failed to invalidate custom domain cache");
  }
}

/**
 * Resolves a custom hostname via redis-cache (60s positive / 30s negative TTL)
 * falling back to PostgreSQL `custom_domains`.
 */
export async function resolveCustomDomainHost(
  rawHost: string,
  options: { db?: Database; cacheRedis?: Redis } = {}
): Promise<CachedCustomDomain | null> {
  const normalized = stripPortAndNormalizeHost(rawHost);
  if (!normalized) return null;

  const env = getEnv();
  const redis = options.cacheRedis ?? getCacheRedis();
  const cacheKey = `${DOMAIN_CACHE_PREFIX}${normalized}`;

  try {
    const cached = await redis.get(cacheKey);
    if (cached === NEGATIVE_SENTINEL) {
      return null;
    }
    if (cached) {
      return JSON.parse(cached) as CachedCustomDomain;
    }
  } catch (error) {
    logger.warn({ err: error, host: normalized }, "Custom domain Redis lookup failed");
  }

  const db = options.db ?? getDb();
  const [row] = await db
    .select({
      id: customDomains.id,
      workspaceId: customDomains.workspaceId,
      profileId: customDomains.profileId,
      hostname: customDomains.hostname,
      targetType: customDomains.targetType,
      status: customDomains.status,
    })
    .from(customDomains)
    .where(eq(customDomains.hostname, normalized))
    .limit(1);

  if (!row) {
    try {
      await redis.set(cacheKey, NEGATIVE_SENTINEL, "EX", env.DOMAIN_NEGATIVE_CACHE_TTL_SECONDS);
    } catch {
      // Non-fatal cache write failure
    }
    return null;
  }

  const value: CachedCustomDomain = {
    id: row.id,
    workspaceId: row.workspaceId,
    profileId: row.profileId,
    hostname: row.hostname.toLowerCase(),
    targetType: row.targetType,
    status: row.status,
  };

  try {
    await redis.set(cacheKey, JSON.stringify(value), "EX", env.DOMAIN_CACHE_TTL_SECONDS);
  } catch {
    // Non-fatal cache write failure
  }

  return value;
}

export async function syncCustomDomainStatus(
  domainId: string,
  options: {
    db?: Database;
    cacheRedis?: Redis;
    fetcher?: typeof fetch;
    zoneId?: string;
    apiToken?: string;
    apiBaseUrl?: string;
    now?: Date;
  } = {}
) {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const [domain] = await db
    .select()
    .from(customDomains)
    .where(eq(customDomains.id, domainId))
    .limit(1);

  if (!domain) return null;

  if (!domain.cfHostnameId) {
    // Attempt initial registration if CF credentials were added after domain creation
    if (isCloudflareSaasConfigured({ zoneId: options.zoneId, apiToken: options.apiToken })) {
      const created = await createCloudflareCustomHostname(domain.hostname, {
        fetcher: options.fetcher,
        zoneId: options.zoneId,
        apiToken: options.apiToken,
        apiBaseUrl: options.apiBaseUrl,
      });
      const [updated] = await db
        .update(customDomains)
        .set({
          cfHostnameId: created.cfHostnameId,
          status: created.status,
          sslStatus: created.sslStatus,
          txtName: created.txtName ?? domain.txtName,
          txtValue: created.txtValue ?? domain.txtValue,
          lastCheckedAt: now,
          verifiedAt: created.status === "ACTIVE" ? now : domain.verifiedAt,
          lastError: created.lastError,
          updatedAt: now,
        })
        .where(eq(customDomains.id, domain.id))
        .returning();
      await invalidateCustomDomainCache(domain.hostname, options.cacheRedis);
      if (domain.status !== updated.status || updated.status === "ACTIVE") {
        await markDomainDirty({ domainId: updated.id });
      }
      return updated;
    }

    const [touched] = await db
      .update(customDomains)
      .set({ lastCheckedAt: now, updatedAt: now })
      .where(eq(customDomains.id, domain.id))
      .returning();
    return touched;
  }

  const cf = await getCloudflareCustomHostname(domain.cfHostnameId, {
    fetcher: options.fetcher,
    zoneId: options.zoneId,
    apiToken: options.apiToken,
    apiBaseUrl: options.apiBaseUrl,
  });

  if (!cf.configured) {
    return domain;
  }

  const [updated] = await db
    .update(customDomains)
    .set({
      status: cf.status,
      sslStatus: cf.sslStatus,
      txtName: cf.txtName ?? domain.txtName,
      txtValue: cf.txtValue ?? domain.txtValue,
      lastCheckedAt: now,
      verifiedAt: cf.status === "ACTIVE" ? (domain.verifiedAt ?? now) : domain.verifiedAt,
      lastError: cf.lastError,
      updatedAt: now,
    })
    .where(eq(customDomains.id, domain.id))
    .returning();

  await invalidateCustomDomainCache(domain.hostname, options.cacheRedis);
  if (domain.status !== updated.status) {
    await markDomainDirty({ domainId: updated.id });
  }

  return updated;
}

/**
 * Periodic BullMQ job polling pending custom domains against Cloudflare for SaaS.
 */
export async function pollPendingCustomDomains(
  options: {
    db?: Database;
    cacheRedis?: Redis;
    fetcher?: typeof fetch;
    zoneId?: string;
    apiToken?: string;
    apiBaseUrl?: string;
    now?: Date;
  } = {}
): Promise<{ checked: number; activated: number; failed: number }> {
  if (!isCloudflareSaasConfigured({ zoneId: options.zoneId, apiToken: options.apiToken })) {
    return { checked: 0, activated: 0, failed: 0 };
  }

  const env = getEnv();
  const db = options.db ?? getDb();
  const pending = await db
    .select({ id: customDomains.id })
    .from(customDomains)
    .where(inArray(customDomains.status, ["PENDING_DNS", "PENDING_SSL"]))
    .orderBy(sql`${customDomains.lastCheckedAt} ASC NULLS FIRST`, asc(customDomains.createdAt))
    .limit(env.DOMAIN_VERIFY_BATCH_SIZE);

  let checked = 0;
  let activated = 0;
  let failed = 0;

  for (const row of pending) {
    try {
      const updated = await syncCustomDomainStatus(row.id, options);
      checked += 1;
      if (updated?.status === "ACTIVE") activated += 1;
      if (updated?.status === "FAILED") failed += 1;
    } catch (error) {
      logger.warn({ err: error, domainId: row.id }, "Failed to poll custom domain status");
    }
  }

  if (checked > 0) {
    logger.info({ checked, activated, failed }, "Polled pending Cloudflare custom hostnames");
  }
  return { checked, activated, failed };
}

export async function assertWorkspaceOwnsCustomDomain(
  db: Database,
  workspaceId: string,
  domainId: string
) {
  const [domain] = await db
    .select()
    .from(customDomains)
    .where(and(eq(customDomains.id, domainId), eq(customDomains.workspaceId, workspaceId)))
    .limit(1);
  return domain ?? null;
}
