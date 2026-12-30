import * as http from "node:http";
import * as https from "node:https";
import { isIP } from "node:net";
import { and, eq, gt } from "drizzle-orm";
import type Redis from "ioredis";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { getReadDb, type Database } from "@/db";
import { linkScans } from "@/db/schema";
import { readBoundedTextBody } from "@/lib/blocks/public-access";
import {
  resolveAndAssertPublicUrl,
  type DnsLookupFn,
  type ResolvedPublicTarget,
} from "@/lib/growth/importer";
import { logger } from "@/lib/logger";
import { evaluateContentRules } from "@/lib/trust/content-rules";
import { extractClientIp, hashIpDaily, sha256Hex } from "@/lib/trust/crypto";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { verifyTurnstileToken } from "@/lib/trust/turnstile";
import { isUnsafeVerdict, normalizeUrlForScan, type LinkVerdict } from "@/lib/trust/web-risk";

export interface LinkRedirectHop {
  url: string;
  status: number;
  location: string | null;
  latencyMs: number;
}

export interface LinkHealthCheckItem {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail";
  detail: string;
}

export interface LinkCheckMetadata {
  title: string | null;
  description: string | null;
  canonicalUrl: string | null;
  robots: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImage: string | null;
  ogSiteName: string | null;
  ogType: string | null;
  twitterCard: string | null;
  twitterTitle: string | null;
  twitterDescription: string | null;
  twitterImage: string | null;
}

export interface LinkCheckReport {
  inputUrl: string;
  finalUrl: string;
  status: number;
  ok: boolean;
  isHttps: boolean;
  contentType: string | null;
  totalLatencyMs: number;
  truncated: boolean;
  hops: LinkRedirectHop[];
  safety: {
    policyStatus: "clean" | "blocked";
    policyReason: string | null;
    cachedVerdict: LinkVerdict | null;
  };
  metadata: LinkCheckMetadata;
  checks: LinkHealthCheckItem[];
}

export class LinkCheckError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface InspectBioLinkOptions {
  dnsLookup?: DnsLookupFn;
  fetcher?: typeof fetch;
  db?: Pick<Database, "select">;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

function normalizeHostWithoutPort(rawHost: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    return closeIdx !== -1 ? trimmed.slice(0, closeIdx + 1) : trimmed;
  }
  const colonIdx = trimmed.indexOf(":");
  return colonIdx !== -1 ? trimmed.slice(0, colonIdx) : trimmed;
}

function getPlatformHostnames(): Set<string> {
  const env = getEnv();
  const hosts = new Set<string>();
  for (const candidate of [env.APP_HOST, env.PUBLIC_HOST]) {
    const normalized = normalizeHostWithoutPort(candidate);
    if (normalized) hosts.add(normalized);
  }
  for (const rawUrl of [env.APP_URL, env.PUBLIC_URL]) {
    try {
      const parsed = new URL(rawUrl);
      const normalized = normalizeHostWithoutPort(parsed.hostname);
      if (normalized) hosts.add(normalized);
    } catch {
      // Ignore unparseable env URLs
    }
  }
  return hosts;
}

async function resolvePublicTargetForLinkCheck(
  rawUrl: string,
  dnsLookup?: DnsLookupFn
): Promise<ResolvedPublicTarget> {
  let target: ResolvedPublicTarget;
  try {
    target = await resolveAndAssertPublicUrl(rawUrl, dnsLookup);
  } catch (error) {
    throw new LinkCheckError(
      error instanceof Error ? error.message : "URL could not be validated.",
      400
    );
  }

  const platformHosts = getPlatformHostnames();
  const normalizedHost = normalizeHostWithoutPort(target.url.hostname);
  if (platformHosts.has(normalizedHost)) {
    throw new LinkCheckError("Checking this platform's own hostnames is not permitted.", 400);
  }

  return target;
}

interface PinnedHopResponse {
  status: number;
  headers: Headers;
  text: string;
  truncated: boolean;
  latencyMs: number;
}

async function readBoundedFetchBody(
  response: Response,
  maxBytes: number
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) {
    const full = await response.text().catch(() => "");
    if (Buffer.byteLength(full, "utf-8") > maxBytes) {
      return { text: Buffer.from(full, "utf-8").subarray(0, maxBytes).toString("utf-8"), truncated: true };
    }
    return { text: full, truncated: false };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  return {
    text: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf-8"),
    truncated,
  };
}

function executePinnedBoundedGet(
  target: ResolvedPublicTarget,
  options: { timeoutMs: number; maxBytes: number; userAgent: string }
): Promise<PinnedHopResponse> {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const isHttps = target.url.protocol === "https:";
    const transport = isHttps ? https : http;
    let settled = false;

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const finishResolve = (val: PinnedHopResponse) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const port = target.url.port
      ? Number.parseInt(target.url.port, 10)
      : isHttps
        ? 443
        : 80;

    const pinnedLookup: NonNullable<http.RequestOptions["lookup"]> = (
      _host,
      lookupOpts,
      cb
    ) => {
      if (lookupOpts && typeof lookupOpts === "object" && lookupOpts.all) {
        cb(null, [{ address: target.pinnedIp, family: target.family }]);
        return;
      }
      cb(null, target.pinnedIp, target.family);
    };

    const reqOptions: https.RequestOptions = {
      protocol: target.url.protocol,
      hostname: target.url.hostname,
      port,
      path: `${target.url.pathname}${target.url.search}`,
      method: "GET",
      headers: {
        Host: target.url.host,
        "User-Agent": options.userAgent,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      lookup: pinnedLookup,
      ...(isHttps && isIP(target.url.hostname) === 0
        ? { servername: target.url.hostname }
        : {}),
    };

    const req = transport.request(reqOptions, (res) => {
      const responseHeaders = new Headers();
      for (const [k, v] of Object.entries(res.headers)) {
        if (typeof v === "string") {
          responseHeaders.set(k, v);
        } else if (Array.isArray(v)) {
          for (const item of v) responseHeaders.append(k, item);
        }
      }

      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        finishResolve({
          status,
          headers: responseHeaders,
          text: "",
          truncated: false,
          latencyMs: Date.now() - startedAt,
        });
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      let truncated = false;

      res.on("data", (chunk: Buffer) => {
        if (settled) return;
        const remaining = options.maxBytes - total;
        if (remaining <= 0) {
          truncated = true;
          req.destroy();
          finishResolve({
            status,
            headers: responseHeaders,
            text: Buffer.concat(chunks, total).toString("utf-8"),
            truncated: true,
            latencyMs: Date.now() - startedAt,
          });
          return;
        }
        if (chunk.byteLength > remaining) {
          chunks.push(chunk.subarray(0, remaining));
          total += remaining;
          truncated = true;
          req.destroy();
          finishResolve({
            status,
            headers: responseHeaders,
            text: Buffer.concat(chunks, total).toString("utf-8"),
            truncated: true,
            latencyMs: Date.now() - startedAt,
          });
          return;
        }
        chunks.push(chunk);
        total += chunk.byteLength;
      });

      res.on("end", () => {
        finishResolve({
          status,
          headers: responseHeaders,
          text: Buffer.concat(chunks, total).toString("utf-8"),
          truncated,
          latencyMs: Date.now() - startedAt,
        });
      });

      res.on("error", (err) => {
        if (truncated && chunks.length > 0) {
          finishResolve({
            status,
            headers: responseHeaders,
            text: Buffer.concat(chunks, total).toString("utf-8"),
            truncated: true,
            latencyMs: Date.now() - startedAt,
          });
          return;
        }
        finishReject(err);
      });
    });

    req.setTimeout(options.timeoutMs, () => {
      req.destroy(new LinkCheckError(`Destination timed out after ${options.timeoutMs}ms.`, 504));
    });

    req.on("error", (err) => {
      if (err instanceof LinkCheckError) {
        finishReject(err);
        return;
      }
      finishReject(new LinkCheckError("Could not reach the destination URL.", 502));
    });

    req.end();
  });
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#([0-9]+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();
}

function parseTagAttributes(tagSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(tagSource)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

function resolveSafeHttpUrl(raw: string | null, baseUrl: string): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    const resolved = new URL(raw.trim(), baseUrl);
    if (resolved.protocol !== "https:" && resolved.protocol !== "http:") {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

export function extractHtmlLinkMetadata(html: string, baseUrl: string, xRobotsTag: string | null): LinkCheckMetadata {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).slice(0, 300) || null : null;

  const metaByKey = new Map<string, string>();
  const metaRegex = /<meta\b[^>]*>/gi;
  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = metaRegex.exec(html)) !== null) {
    const attrs = parseTagAttributes(metaMatch[0]);
    const key = (attrs.property ?? attrs.name ?? "").toLowerCase().trim();
    const content = attrs.content?.trim();
    if (key && content && !metaByKey.has(key)) {
      metaByKey.set(key, content.slice(0, 500));
    }
  }

  let canonicalRaw: string | null = null;
  const linkRegex = /<link\b[^>]*>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRegex.exec(html)) !== null) {
    const attrs = parseTagAttributes(linkMatch[0]);
    const relTokens = (attrs.rel ?? "").toLowerCase().split(/\s+/);
    if (relTokens.includes("canonical") && attrs.href) {
      canonicalRaw = attrs.href;
      break;
    }
  }

  const metaRobots = metaByKey.get("robots") ?? null;

  return {
    title,
    description: metaByKey.get("description") ?? null,
    canonicalUrl: resolveSafeHttpUrl(canonicalRaw, baseUrl),
    robots: xRobotsTag ?? metaRobots,
    ogTitle: metaByKey.get("og:title") ?? null,
    ogDescription: metaByKey.get("og:description") ?? null,
    ogImage: resolveSafeHttpUrl(metaByKey.get("og:image") ?? null, baseUrl),
    ogSiteName: metaByKey.get("og:site_name") ?? null,
    ogType: metaByKey.get("og:type") ?? null,
    twitterCard: metaByKey.get("twitter:card") ?? null,
    twitterTitle: metaByKey.get("twitter:title") ?? null,
    twitterDescription: metaByKey.get("twitter:description") ?? null,
    twitterImage: resolveSafeHttpUrl(metaByKey.get("twitter:image") ?? null, baseUrl),
  };
}

/**
 * Inspects a public URL with SSRF-pinned DNS resolution, per-hop redirect validation,
 * bounded HTML streaming, Open Graph / Twitter Card extraction, and local/cached safety checks.
 */
export async function inspectPublicBioLink(
  rawUrl: string,
  options: InspectBioLinkOptions = {}
): Promise<LinkCheckReport> {
  const env = getEnv();
  const timeoutMs = options.timeoutMs ?? env.TOOLS_LINK_CHECKER_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? env.TOOLS_LINK_CHECKER_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? env.TOOLS_LINK_CHECKER_MAX_REDIRECTS;
  const userAgent = `${env.APP_NAME}LinkChecker/1.0 (+${env.PUBLIC_URL.replace(/\/$/, "")}/tools/bio-link-checker)`;

  let normalizedInput = rawUrl.trim();
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(normalizedInput)) {
    normalizedInput = `https://${normalizedInput}`;
  }

  const startedAt = Date.now();
  const hops: LinkRedirectHop[] = [];
  const visited = new Set<string>();
  let currentUrl = normalizedInput;

  for (let hopIndex = 0; hopIndex <= maxRedirects; hopIndex++) {
    const target = await resolvePublicTargetForLinkCheck(currentUrl, options.dnsLookup);
    const canonicalCurrent = target.url.toString();

    if (visited.has(canonicalCurrent)) {
      throw new LinkCheckError("Redirect loop detected while inspecting this URL.", 400);
    }
    visited.add(canonicalCurrent);

    let hopResponse: PinnedHopResponse;
    if (options.fetcher) {
      const hopStart = Date.now();
      const res = await options.fetcher(canonicalCurrent, {
        method: "GET",
        redirect: "manual",
        headers: {
          "User-Agent": userAgent,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const isRedirect = res.status >= 300 && res.status < 400;
      const body = isRedirect ? { text: "", truncated: false } : await readBoundedFetchBody(res, maxBytes);
      hopResponse = {
        status: res.status,
        headers: res.headers,
        text: body.text,
        truncated: body.truncated,
        latencyMs: Date.now() - hopStart,
      };
    } else {
      hopResponse = await executePinnedBoundedGet(target, {
        timeoutMs,
        maxBytes,
        userAgent,
      });
    }

    const location = hopResponse.headers.get("location");
    hops.push({
      url: canonicalCurrent,
      status: hopResponse.status,
      location,
      latencyMs: hopResponse.latencyMs,
    });

    if (hopResponse.status >= 300 && hopResponse.status < 400 && location) {
      if (hopIndex >= maxRedirects) {
        throw new LinkCheckError(
          `Exceeded maximum redirect hops (${maxRedirects}) while inspecting this URL.`,
          400
        );
      }
      try {
        currentUrl = new URL(location, canonicalCurrent).toString();
      } catch {
        throw new LinkCheckError("Encountered an invalid redirect Location header.", 400);
      }
      continue;
    }

    const finalUrl = canonicalCurrent;
    const isHttps = finalUrl.startsWith("https://");
    const contentType = hopResponse.headers.get("content-type");
    const xRobotsTag = hopResponse.headers.get("x-robots-tag");
    const isHtml = !contentType || /html|xhtml|xml/i.test(contentType);

    const metadata: LinkCheckMetadata = isHtml
      ? extractHtmlLinkMetadata(hopResponse.text, finalUrl, xRobotsTag)
      : {
          title: null,
          description: null,
          canonicalUrl: null,
          robots: xRobotsTag,
          ogTitle: null,
          ogDescription: null,
          ogImage: null,
          ogSiteName: null,
          ogType: null,
          twitterCard: null,
          twitterTitle: null,
          twitterDescription: null,
          twitterImage: null,
        };

    // Zero-cost local policy check + read-only cached link_scans lookup (never amplifies paid API spend)
    const policy = evaluateContentRules({
      urls: [normalizedInput, finalUrl],
      texts: [metadata.title, metadata.description, metadata.ogTitle, metadata.ogDescription].filter(
        (v): v is string => Boolean(v)
      ),
    });

    let cachedVerdict: LinkVerdict | null = null;
    try {
      const scanNormalized = normalizeUrlForScan(finalUrl);
      const urlHash = sha256Hex(scanNormalized);
      const db = options.db ?? getReadDb();
      const [scanRow] = await db
        .select({ verdict: linkScans.verdict })
        .from(linkScans)
        .where(and(eq(linkScans.urlHash, urlHash), gt(linkScans.expiresAt, new Date())))
        .limit(1);
      cachedVerdict = scanRow?.verdict ?? null;
    } catch {
      cachedVerdict = null;
    }

    const redirectCount = Math.max(0, hops.length - 1);
    const hasSocialTitle = Boolean(metadata.ogTitle || metadata.twitterTitle || metadata.title);
    const hasSocialImage = Boolean(metadata.ogImage || metadata.twitterImage);
    const isNoindex = Boolean(metadata.robots && /noindex/i.test(metadata.robots));
    const unsafeCached = cachedVerdict !== null && isUnsafeVerdict(cachedVerdict);

    const checks: LinkHealthCheckItem[] = [
      {
        id: "http_status",
        label: "HTTP availability",
        status:
          hopResponse.status >= 200 && hopResponse.status < 300
            ? "pass"
            : hopResponse.status >= 300 && hopResponse.status < 400
              ? "warn"
              : "fail",
        detail: `Final destination returned HTTP ${hopResponse.status}.`,
      },
      {
        id: "https",
        label: "HTTPS encryption",
        status: isHttps ? "pass" : "warn",
        detail: isHttps
          ? "Final URL uses HTTPS."
          : "Final URL uses unencrypted HTTP; in-app browsers may show warnings.",
      },
      {
        id: "redirects",
        label: "Redirect chain",
        status: redirectCount === 0 ? "pass" : redirectCount <= 2 ? "pass" : "warn",
        detail:
          redirectCount === 0
            ? "Direct destination with 0 redirects."
            : `${redirectCount} redirect hop${redirectCount === 1 ? "" : "s"} before landing.`,
      },
      {
        id: "social_preview",
        label: "Social share card",
        status: hasSocialTitle && hasSocialImage ? "pass" : hasSocialTitle ? "warn" : "warn",
        detail:
          hasSocialTitle && hasSocialImage
            ? "Title and preview image detected for social share cards."
            : hasSocialTitle
              ? "Title found, but og:image / twitter:image is missing."
              : "Missing Open Graph / HTML title metadata.",
      },
      {
        id: "indexing",
        label: "Search indexing",
        status: isNoindex ? "warn" : "pass",
        detail: isNoindex
          ? `Page emits robots directive (${metadata.robots}).`
          : "Page allows search engine indexing.",
      },
      {
        id: "safety",
        label: "Link safety",
        status: !policy.flagged && !unsafeCached ? "pass" : "fail",
        detail:
          policy.flagged
            ? policy.reasons[0] ?? "Blocked by platform content safety policy."
            : unsafeCached
              ? `Flagged as ${cachedVerdict} in cached link safety scans.`
              : "Passed platform link safety checks.",
      },
    ];

    return {
      inputUrl: normalizedInput,
      finalUrl,
      status: hopResponse.status,
      ok: hopResponse.status >= 200 && hopResponse.status < 300,
      isHttps,
      contentType,
      totalLatencyMs: Date.now() - startedAt,
      truncated: hopResponse.truncated,
      hops,
      safety: {
        policyStatus: !policy.flagged && !unsafeCached ? "clean" : "blocked",
        policyReason: policy.flagged
          ? policy.reasons[0] ?? "Blocked by content safety rules."
          : unsafeCached
            ? `Flagged as ${cachedVerdict}`
            : null,
        cachedVerdict,
      },
      metadata,
      checks,
    };
  }

  throw new LinkCheckError(`Exceeded maximum redirect hops (${maxRedirects}).`, 400);
}

const linkCheckPayloadSchema = z.object({
  url: z.string().trim().min(1, "Enter a URL to inspect.").max(2048),
  _hp: z.string().max(200).optional(),
  turnstileToken: z.string().max(2048).optional(),
});

export async function handlePublicLinkCheckRequest(
  request: Request,
  options: InspectBioLinkOptions & {
    skipRateLimit?: boolean;
    skipTurnstile?: boolean;
    cacheRedis?: Redis;
  } = {}
): Promise<Response> {
  const env = getEnv();
  const headers = { "Cache-Control": "private, no-store" };

  const bodyResult = await readBoundedTextBody(request, env.TOOLS_API_MAX_BODY_BYTES);
  if (!bodyResult.ok) {
    return NextResponse.json(
      {
        error:
          bodyResult.reason === "too_large"
            ? "Request body is too large."
            : "Could not read request body.",
      },
      { status: bodyResult.reason === "too_large" ? 413 : 400, headers }
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(bodyResult.text);
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400, headers });
  }

  const parsed = linkCheckPayloadSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid URL input." },
      { status: 400, headers }
    );
  }

  if (parsed.data._hp && parsed.data._hp.trim().length > 0) {
    return NextResponse.json({ error: "Request rejected." }, { status: 400, headers });
  }

  const clientIp = extractClientIp(request.headers);
  if (!options.skipRateLimit) {
    const ipHash = hashIpDaily(clientIp, env.BETTER_AUTH_SECRET);
    const rl = await checkRateLimit({
      namespace: "tools:link-check",
      identifier: ipHash,
      limit: env.RATE_LIMIT_TOOLS_LINK_CHECK_MAX,
      windowSeconds: env.RATE_LIMIT_TOOLS_LINK_CHECK_WINDOW_SECONDS,
      redis: options.cacheRedis,
    });
    if (!rl.allowed) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((rl.resetAt.getTime() - Date.now()) / 1000)
      );
      return NextResponse.json(
        { error: "Too many link checks. Please wait a minute before trying again." },
        {
          status: 429,
          headers: {
            ...headers,
            "Retry-After": String(retryAfterSeconds),
          },
        }
      );
    }
  }

  if (!options.skipTurnstile && env.TURNSTILE_SECRET_KEY) {
    const tsOk = await verifyTurnstileToken({
      token: parsed.data.turnstileToken,
      remoteIp: clientIp,
    });
    if (!tsOk.success) {
      return NextResponse.json(
        { error: "Please complete the human verification challenge and try again." },
        { status: 403, headers }
      );
    }
  }

  try {
    const report = await inspectPublicBioLink(parsed.data.url, options);
    return NextResponse.json(report, { status: 200, headers });
  } catch (error) {
    if (error instanceof LinkCheckError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers });
    }
    logger.warn({ err: error }, "Public bio link checker failed unexpectedly");
    return NextResponse.json(
      { error: "Unable to inspect that URL right now." },
      { status: 502, headers }
    );
  }
}
