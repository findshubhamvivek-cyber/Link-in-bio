import { lookup } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import { isIP } from "node:net";
import blockedHostsData from "../../../data/importer-blocked-hosts.json";
import socialPlatformsData from "../../../data/social-platforms.json";
import { getEnv } from "@/config/env";
import { getCacheRedis } from "@/lib/redis";
import { sha256Hex } from "@/lib/trust/crypto";

const BLOCKED_HOSTS = new Set(
  (blockedHostsData as string[]).map((h) => h.trim().toLowerCase())
);

const SOCIAL_HOST_TO_PLATFORM = new Map<string, string>();
for (const entry of socialPlatformsData as Array<{
  id: string;
  label: string;
  hosts?: string[];
}>) {
  for (const host of entry.hosts ?? []) {
    SOCIAL_HOST_TO_PLATFORM.set(host.toLowerCase(), entry.id);
  }
}

export interface DnsAddressRecord {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsAddressRecord[]>;

export interface ImportedLinkItem {
  title: string;
  url: string;
}

export interface ImportedSocialItem {
  platform: string;
  url: string;
}

export interface ImportedProfileDraft {
  sourceUrl: string;
  sourceType: "linktree" | "website";
  suggestedSlug: string;
  displayName: string;
  bio: string;
  links: ImportedLinkItem[];
  socials: ImportedSocialItem[];
}

export interface ImportUrlOptions {
  dnsLookup?: DnsLookupFn;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  skipRobotsCache?: boolean;
}

export interface ResolvedPublicTarget {
  url: URL;
  pinnedIp: string;
  family: 4 | 6;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isPrivateIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return true;
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // multicast & reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

/**
 * Expands any valid IPv6 literal (including :: compression and dotted-quad IPv4 suffix)
 * into its 8 canonical 16-bit hextets.
 */
function expandIpv6ToHextets(ip: string): number[] | null {
  let working = ip.toLowerCase();
  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.includes(".")) {
    const ipv4Tail = working.slice(lastColon + 1);
    const octets = parseIpv4Octets(ipv4Tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleParts = working.split("::");
  if (doubleParts.length > 2) return null;

  const parseSegment = (seg: string): number[] | null => {
    if (!seg) return [];
    const tokens = seg.split(":");
    const nums: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      nums.push(Number.parseInt(token, 16));
    }
    return nums;
  };

  if (doubleParts.length === 1) {
    const full = parseSegment(doubleParts[0]);
    return full && full.length === 8 ? full : null;
  }

  const left = parseSegment(doubleParts[0]);
  const right = parseSegment(doubleParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function hextetsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const withoutZone = cleaned.split("%")[0] ?? cleaned;
  const family = isIP(withoutZone);
  if (family === 4) {
    return isPrivateIpv4(withoutZone);
  }
  if (family === 6) {
    const h = expandIpv6ToHextets(withoutZone);
    if (!h) return true;

    const allZeroPrefix6 =
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
    // :: (unspecified), ::1 (loopback), ::a.b.c.d (IPv4-compatible)
    if (allZeroPrefix6) return true;
    // ::ffff:0:0/96 IPv4-mapped IPv6
    if (
      h[0] === 0 &&
      h[1] === 0 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0xffff
    ) {
      return isPrivateIpv4(hextetsToIpv4(h[6], h[7]));
    }
    // 64:ff9b::/96 (RFC 6052 well-known NAT64) & 64:ff9b:1::/48 (RFC 8215 local NAT64)
    if (h[0] === 0x0064 && h[1] === 0xff9b) {
      if (h[2] === 0x0001) return true;
      if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
        return isPrivateIpv4(hextetsToIpv4(h[6], h[7]));
      }
    }
    // 100::/64 Discard-Only (RFC 6666)
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
    // 2001:0000::/32 Teredo (RFC 4380) — embeds obfuscated IPv4 server/client
    if (h[0] === 0x2001 && h[1] === 0x0000) return true;
    // 2001:2::/48 Benchmarking (RFC 5180)
    if (h[0] === 0x2001 && h[1] === 0x0002 && h[2] === 0x0000) return true;
    // 2001:db8::/32 Documentation (RFC 3849)
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true;
    // 2002::/16 6to4 (RFC 3056) — embeds IPv4 in hextets [1..2]
    if (h[0] === 0x2002) {
      return isPrivateIpv4(hextetsToIpv4(h[1], h[2]));
    }
    // fc00::/7 ULA, fe80::/10 link-local, fec0::/10 deprecated site-local, ff00::/8 multicast, 0000::/8 reserved
    const firstHextet = h[0];
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    if ((firstHextet & 0xffc0) === 0xfec0) return true;
    if ((firstHextet & 0xff00) === 0xff00) return true;
    if ((firstHextet & 0xff00) === 0x0000) return true;
    return false;
  }
  return true;
}

function isHostBlocked(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (BLOCKED_HOSTS.has(lower)) return true;
  for (const blocked of BLOCKED_HOSTS) {
    if (lower.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

export async function resolveAndAssertPublicUrl(
  rawUrl: string,
  dnsLookup: DnsLookupFn = (hostname) => lookup(hostname, { all: true })
): Promise<ResolvedPublicTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Enter a valid public URL starting with https:// or http://.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only http:// and https:// URLs can be imported.");
  }

  if (parsed.username || parsed.password) {
    throw new Error("URLs containing embedded credentials are not allowed.");
  }

  if (parsed.port && parsed.port !== "80" && parsed.port !== "443") {
    throw new Error("Only standard HTTP/HTTPS ports (80, 443) are permitted.");
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new Error("Private or local hostnames cannot be imported.");
  }

  if (isHostBlocked(hostname)) {
    throw new Error(`Importing from ${hostname} is disabled by platform policy.`);
  }

  const strippedHost = hostname.replace(/^\[|\]$/g, "");
  const literalFamily = isIP(strippedHost);
  if (literalFamily !== 0) {
    if (isPrivateOrReservedIp(strippedHost)) {
      throw new Error("Private or reserved IP addresses are blocked.");
    }
    return { url: parsed, pinnedIp: strippedHost, family: literalFamily as 4 | 6 };
  }

  const records = await dnsLookup(hostname).catch(() => []);
  if (records.length === 0) {
    throw new Error(`Could not resolve hostname ${hostname}.`);
  }

  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error("Target host resolves to a private or reserved IP address.");
    }
  }

  const preferred = records.find((r) => r.family === 4) ?? records[0];
  const resolvedFamily = preferred.family === 6 ? 6 : 4;
  return { url: parsed, pinnedIp: preferred.address, family: resolvedFamily };
}

export async function assertPublicUrlAndResolve(
  rawUrl: string,
  dnsLookup: DnsLookupFn = (hostname) => lookup(hostname, { all: true })
): Promise<URL> {
  const resolved = await resolveAndAssertPublicUrl(rawUrl, dnsLookup);
  return resolved.url;
}

/**
 * Executes a single HTTP(S) GET request pinned strictly to the validated IP address
 * (eliminating DNS-rebinding TOCTOU) while preserving TLS SNI and Host header,
 * and enforcing timeout and max response byte cap while streaming.
 */
async function executePinnedGet(
  target: ResolvedPublicTarget,
  options: {
    headers: Record<string, string>;
    timeoutMs: number;
    maxBytes: number;
  }
): Promise<{
  status: number;
  headers: Headers;
  text: string;
}> {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.protocol === "https:";
    const transport = isHttps ? https : http;
    let settled = false;

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const finishResolve = (val: { status: number; headers: Headers; text: string }) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const port = target.url.port
      ? Number.parseInt(target.url.port, 10)
      : isHttps
        ? 443
        : 80;

    // Pin socket DNS resolution strictly to the already-validated IP address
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
        ...options.headers,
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

      // For redirects or error statuses, discard body immediately
      if (status >= 300 && status < 400) {
        res.resume();
        finishResolve({ status, headers: responseHeaders, text: "" });
        return;
      }

      const declaredLen = responseHeaders.get("content-length");
      if (declaredLen && Number.parseInt(declaredLen, 10) > options.maxBytes) {
        req.destroy();
        finishReject(
          new Error(`Response exceeds the ${Math.round(options.maxBytes / 1024)} KB import limit.`)
        );
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;

      res.on("data", (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > options.maxBytes) {
          req.destroy();
          finishReject(
            new Error(`Response exceeds the ${Math.round(options.maxBytes / 1024)} KB import limit.`)
          );
          return;
        }
        chunks.push(chunk);
      });

      res.on("end", () => {
        const text = Buffer.concat(chunks, total).toString("utf-8");
        finishResolve({ status, headers: responseHeaders, text });
      });

      res.on("error", (err) => finishReject(err));
    });

    req.setTimeout(options.timeoutMs, () => {
      req.destroy(new Error(`Request timed out after ${options.timeoutMs}ms.`));
    });

    req.on("error", (err) => finishReject(err));
    req.end();
  });
}

async function readResponseTextWithCap(response: Response, maxBytes: number): Promise<string> {
  const declaredLen = response.headers.get("content-length");
  if (declaredLen && Number.parseInt(declaredLen, 10) > maxBytes) {
    throw new Error(`Response exceeds the ${Math.round(maxBytes / 1024)} KB import limit.`);
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf-8") > maxBytes) {
      throw new Error(`Response exceeds the ${Math.round(maxBytes / 1024)} KB import limit.`);
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Response exceeds the ${Math.round(maxBytes / 1024)} KB import limit.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

/**
 * Reads a fetch Response body into a Buffer with a strict streaming byte cap
 * (aborts early before allocating unbounded memory).
 */
export async function readResponseBufferWithCap(
  response: Response,
  maxBytes: number
): Promise<Buffer> {
  const declaredLen = response.headers.get("content-length");
  if (declaredLen && Number.parseInt(declaredLen, 10) > maxBytes) {
    throw new Error(`Response exceeds the ${Math.round(maxBytes / 1024)} KB size limit.`);
  }

  if (!response.body) {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(`Response exceeds the ${Math.round(maxBytes / 1024)} KB size limit.`);
    }
    return Buffer.from(ab);
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Response exceeds the ${Math.round(maxBytes / 1024)} KB size limit.`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, total);
}

function executePinnedBinaryGet(
  target: ResolvedPublicTarget,
  options: {
    headers: Record<string, string>;
    timeoutMs: number;
    maxBytes: number;
  }
): Promise<{ status: number; headers: Headers; buffer: Buffer }> {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.protocol === "https:";
    const transport = isHttps ? https : http;
    let settled = false;

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const finishResolve = (val: { status: number; headers: Headers; buffer: Buffer }) => {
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

    const req = transport.request(
      {
        protocol: target.url.protocol,
        hostname: target.url.hostname,
        port,
        path: `${target.url.pathname}${target.url.search}`,
        method: "GET",
        headers: {
          Host: target.url.host,
          ...options.headers,
        },
        lookup: pinnedLookup,
        ...(isHttps && isIP(target.url.hostname) === 0
          ? { servername: target.url.hostname }
          : {}),
      },
      (res) => {
        const responseHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (typeof v === "string") responseHeaders.set(k, v);
          else if (Array.isArray(v)) {
            for (const item of v) responseHeaders.append(k, item);
          }
        }

        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          finishResolve({ status, headers: responseHeaders, buffer: Buffer.alloc(0) });
          return;
        }

        const declaredLen = responseHeaders.get("content-length");
        if (declaredLen && Number.parseInt(declaredLen, 10) > options.maxBytes) {
          req.destroy();
          finishReject(
            new Error(`Response exceeds the ${Math.round(options.maxBytes / 1024)} KB size limit.`)
          );
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;

        res.on("data", (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > options.maxBytes) {
            req.destroy();
            finishReject(
              new Error(`Response exceeds the ${Math.round(options.maxBytes / 1024)} KB size limit.`)
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          finishResolve({ status, headers: responseHeaders, buffer: Buffer.concat(chunks, total) });
        });
        res.on("error", (err) => finishReject(err));
      }
    );

    req.setTimeout(options.timeoutMs, () => {
      req.destroy(new Error(`Request timed out after ${options.timeoutMs}ms.`));
    });
    req.on("error", (err) => finishReject(err));
    req.end();
  });
}

/**
 * Fetches binary media over HTTPS with DNS-pinned SSRF protection, redirect hop re-validation,
 * strict timeout, and streaming response byte cap.
 */
export async function fetchPinnedBinaryWithCap(
  rawUrl: string,
  options: {
    timeoutMs: number;
    maxBytes: number;
    maxRedirects?: number;
    requireHttps?: boolean;
    dnsLookup?: DnsLookupFn;
  }
): Promise<{ status: number; headers: Headers; buffer: Buffer }> {
  const maxRedirects = options.maxRedirects ?? 3;
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const target = await resolveAndAssertPublicUrl(currentUrl, options.dnsLookup);
    if (options.requireHttps && target.url.protocol !== "https:") {
      throw new Error("Remote media URL must use HTTPS.");
    }

    const res = await executePinnedBinaryGet(target, {
      headers: { Accept: "image/*,*/*;q=0.8" },
      timeoutMs: options.timeoutMs,
      maxBytes: options.maxBytes,
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location || hop === maxRedirects) {
        throw new Error("Too many redirects while fetching remote media.");
      }
      currentUrl = new URL(location, target.url).toString();
      continue;
    }

    return res;
  }

  throw new Error("Too many redirects while fetching remote media.");
}

/**
 * Matches a robots.txt rule pattern (RFC 9309: supports `*` wildcards and `$` end anchor)
 * and returns the matched rule specificity length, or -1 if it does not match.
 */
function matchRobotsRuleSpecificity(pattern: string, pathname: string): number {
  if (!pattern) return -1;
  const endAnchored = pattern.endsWith("$");
  const core = endAnchored ? pattern.slice(0, -1) : pattern;
  const escaped = core
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*");
  const regex = new RegExp(`^${escaped}${endAnchored ? "$" : ""}`);
  if (!regex.test(pathname)) return -1;
  return pattern.length;
}

interface RobotsGroup {
  agents: string[];
  allows: string[];
  disallows: string[];
}

/**
 * RFC 9309 robots.txt evaluator:
 * - Consecutive User-agent lines share a single group (OR-accumulated).
 * - Specific product-token matches take precedence over wildcard `*` groups.
 * - Supports `*` wildcard and `$` end-of-URL anchor matching, longest rule wins (Allow beats equal-length Disallow).
 */
export function isPathAllowedByRobots(
  robotsTxt: string,
  pathname: string,
  botName: string
): boolean {
  const lines = robotsTxt.split(/\r?\n/);
  const lowerBot = botName.toLowerCase();
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let seenRuleInGroup = false;

  for (const rawLine of lines) {
    const line = rawLine.split("#")[0]?.trim() ?? "";
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const directive = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (directive === "user-agent") {
      const agent = value.toLowerCase();
      if (!agent) continue;
      if (!current || seenRuleInGroup) {
        current = { agents: [agent], allows: [], disallows: [] };
        groups.push(current);
        seenRuleInGroup = false;
      } else {
        current.agents.push(agent);
      }
    } else if (current && directive === "disallow") {
      seenRuleInGroup = true;
      if (value) current.disallows.push(value);
    } else if (current && directive === "allow") {
      seenRuleInGroup = true;
      if (value) current.allows.push(value);
    }
  }

  // Pick the most specific matching User-agent token(s); fall back to "*" groups only if no specific match exists
  let bestAgentLen = 0;
  for (const group of groups) {
    for (const agent of group.agents) {
      if (agent !== "*" && lowerBot.includes(agent) && agent.length > bestAgentLen) {
        bestAgentLen = agent.length;
      }
    }
  }

  const applicableGroups =
    bestAgentLen > 0
      ? groups.filter((g) =>
          g.agents.some((a) => a !== "*" && lowerBot.includes(a) && a.length === bestAgentLen)
        )
      : groups.filter((g) => g.agents.includes("*"));

  let bestDisallowLen = -1;
  let bestAllowLen = -1;

  for (const group of applicableGroups) {
    for (const rule of group.disallows) {
      const spec = matchRobotsRuleSpecificity(rule, pathname);
      if (spec > bestDisallowLen) bestDisallowLen = spec;
    }
    for (const rule of group.allows) {
      const spec = matchRobotsRuleSpecificity(rule, pathname);
      if (spec > bestAllowLen) bestAllowLen = spec;
    }
  }

  if (bestDisallowLen < 0) return true;
  return bestAllowLen >= bestDisallowLen;
}

async function checkRobotsAllowed(
  target: ResolvedPublicTarget,
  userAgent: string,
  botToken: string,
  options: {
    dnsLookup: DnsLookupFn;
    customFetcher?: typeof fetch;
    timeoutMs: number;
    skipRobotsCache?: boolean;
  }
): Promise<boolean> {
  const env = getEnv();
  const cacheKey = `robots:${sha256Hex(target.url.origin)}`;
  let robotsBody: string | null = null;

  if (!options.skipRobotsCache) {
    try {
      robotsBody = await getCacheRedis().get(cacheKey);
    } catch {
      robotsBody = null;
    }
  }

  if (robotsBody === null) {
    const robotsTimeoutMs = Math.min(options.timeoutMs, env.IMPORTER_ROBOTS_TIMEOUT_MS);
    try {
      const robotsUrl = new URL("/robots.txt", target.url.origin);
      const robotsTarget: ResolvedPublicTarget = {
        url: robotsUrl,
        pinnedIp: target.pinnedIp,
        family: target.family,
      };
      if (options.customFetcher) {
        await resolveAndAssertPublicUrl(robotsUrl.toString(), options.dnsLookup);
        const res = await options.customFetcher(robotsUrl.toString(), {
          method: "GET",
          redirect: "manual",
          headers: { "User-Agent": userAgent },
          signal: AbortSignal.timeout(robotsTimeoutMs),
        });
        robotsBody = res.ok
          ? await readResponseTextWithCap(res, env.IMPORTER_ROBOTS_MAX_BYTES)
          : "";
      } else {
        const res = await executePinnedGet(robotsTarget, {
          headers: { "User-Agent": userAgent },
          timeoutMs: robotsTimeoutMs,
          maxBytes: env.IMPORTER_ROBOTS_MAX_BYTES,
        });
        robotsBody = res.status >= 200 && res.status < 300 ? res.text : "";
      }
    } catch {
      robotsBody = "";
    }

    if (!options.skipRobotsCache) {
      try {
        await getCacheRedis().set(
          cacheKey,
          robotsBody,
          "EX",
          env.IMPORTER_ROBOTS_CACHE_TTL_SECONDS
        );
      } catch {
        // Ignore cache write errors
      }
    }
  }

  if (!robotsBody) return true;
  return isPathAllowedByRobots(robotsBody, target.url.pathname || "/", botToken);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'")
    .replaceAll("&nbsp;", " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, " "));
}

function deriveSlugSuggestion(url: URL, displayName: string): string {
  const pathSeg = url.pathname.split("/").filter(Boolean)[0] ?? "";
  const candidate = (pathSeg || displayName || url.hostname.split(".")[0] || "creator")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/[-_]{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 32);
  return candidate.length >= 3 ? candidate : `${candidate || "page"}-bio`;
}

function classifySocialUrl(rawUrl: string): string | null {
  if (rawUrl.startsWith("mailto:")) return "email";
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (SOCIAL_HOST_TO_PLATFORM.has(host)) {
      return SOCIAL_HOST_TO_PLATFORM.get(host) ?? null;
    }
    if (host.endsWith(".substack.com")) return "substack";
  } catch {
    return null;
  }
  return null;
}

function tryParseLinktreeNextData(
  html: string,
  finalUrl: URL,
  limits: { maxLinks: number; maxSocials: number }
): ImportedProfileDraft | null {
  const nextDataMatch = /<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(
    html
  );
  if (!nextDataMatch?.[1]) return null;

  try {
    const parsed = JSON.parse(nextDataMatch[1]) as {
      props?: {
        pageProps?: {
          account?: {
            username?: string;
            pageTitle?: string;
            description?: string;
            links?: Array<{ title?: string; url?: string; type?: string }>;
            socialLinks?: Array<{ url?: string; type?: string }>;
          };
          links?: Array<{ title?: string; url?: string; type?: string }>;
          socialLinks?: Array<{ url?: string; type?: string }>;
        };
      };
    };

    const pageProps = parsed.props?.pageProps;
    const account = pageProps?.account;
    const rawLinks = pageProps?.links ?? account?.links ?? [];
    const rawSocials = pageProps?.socialLinks ?? account?.socialLinks ?? [];
    if (!account && rawLinks.length === 0) return null;

    const displayName = (account?.pageTitle || account?.username || "Creator").slice(0, 80);
    const bio = (account?.description || "").slice(0, 300);

    const seenUrls = new Set<string>();
    const links: ImportedLinkItem[] = [];
    const socials: ImportedSocialItem[] = [];

    for (const social of rawSocials) {
      if (!social.url) continue;
      const platform = classifySocialUrl(social.url) ?? "website";
      if (!seenUrls.has(social.url) && socials.length < limits.maxSocials) {
        seenUrls.add(social.url);
        socials.push({ platform, url: social.url });
      }
    }

    for (const link of rawLinks) {
      if (!link.url) continue;
      if (!link.url.startsWith("https://") && !link.url.startsWith("http://")) continue;
      if (seenUrls.has(link.url)) continue;
      seenUrls.add(link.url);
      if (links.length < limits.maxLinks) {
        links.push({
          title: (link.title?.trim() || link.url).slice(0, 140),
          url: link.url,
        });
      }
    }

    return {
      sourceUrl: finalUrl.toString(),
      sourceType: "linktree",
      suggestedSlug: deriveSlugSuggestion(finalUrl, account?.username || displayName),
      displayName,
      bio,
      links,
      socials,
    };
  } catch {
    return null;
  }
}

function parseGenericWebsiteHtml(
  html: string,
  finalUrl: URL,
  limits: { maxLinks: number; maxSocials: number }
): ImportedProfileDraft {
  const ogTitle =
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1] ??
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i.exec(html)?.[1];
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const ogDesc =
    /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1] ??
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1] ??
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i.exec(html)?.[1];

  const displayName = decodeHtmlEntities(ogTitle || titleTag || finalUrl.hostname).slice(0, 80);
  const bio = decodeHtmlEntities(ogDesc || "").slice(0, 300);

  const links: ImportedLinkItem[] = [];
  const socials: ImportedSocialItem[] = [];
  const seen = new Set<string>();

  const anchorRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    const rawHref = decodeHtmlEntities(match[1] ?? "");
    const rawText = stripTags(match[2] ?? "");
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:")) continue;

    let resolvedHref: string;
    if (rawHref.startsWith("mailto:")) {
      resolvedHref = rawHref;
    } else {
      try {
        const resolved = new URL(rawHref, finalUrl);
        if (resolved.protocol !== "https:" && resolved.protocol !== "http:") continue;
        // Skip self-referential anchor links to the exact imported URL
        if (resolved.origin === finalUrl.origin && resolved.pathname === finalUrl.pathname) {
          continue;
        }
        resolvedHref = resolved.toString();
      } catch {
        continue;
      }
    }

    if (seen.has(resolvedHref)) continue;
    seen.add(resolvedHref);

    const socialPlatform = classifySocialUrl(resolvedHref);
    if (socialPlatform && socials.length < limits.maxSocials) {
      socials.push({ platform: socialPlatform, url: resolvedHref });
      continue;
    }

    if (
      (resolvedHref.startsWith("https://") || resolvedHref.startsWith("http://")) &&
      links.length < limits.maxLinks
    ) {
      const cleanLabel = rawText.slice(0, 140) || new URL(resolvedHref).hostname;
      links.push({ title: cleanLabel, url: resolvedHref });
    }
  }

  return {
    sourceUrl: finalUrl.toString(),
    sourceType: "website",
    suggestedSlug: deriveSlugSuggestion(finalUrl, displayName),
    displayName,
    bio,
    links,
    socials,
  };
}

/**
 * SSRF-hardened URL importer for Linktree pages and generic creator websites.
 * Pins TCP socket connections to the exact validated IP (preventing DNS rebinding TOCTOU),
 * re-validates every redirect hop, respects RFC 9309 robots.txt, and caps timeout + body size.
 */
export async function importProfileFromUrl(
  rawUrl: string,
  options: ImportUrlOptions = {}
): Promise<ImportedProfileDraft> {
  const env = getEnv();
  const dnsLookup = options.dnsLookup ?? ((hostname) => lookup(hostname, { all: true }));
  const customFetcher = options.fetcher;
  const timeoutMs = options.timeoutMs ?? env.IMPORTER_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? env.IMPORTER_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? env.IMPORTER_MAX_REDIRECTS;
  const limits = {
    maxLinks: env.IMPORTER_MAX_LINKS,
    maxSocials: env.IMPORTER_MAX_SOCIALS,
  };
  const botToken = `${env.APP_NAME.replace(/\s+/g, "")}Importer`;
  const userAgent = `${botToken}/1.0 (+${env.PUBLIC_URL.replace(/\/$/, "")}/support)`;

  let currentTarget = await resolveAndAssertPublicUrl(rawUrl, dnsLookup);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const robotsOk = await checkRobotsAllowed(currentTarget, userAgent, botToken, {
      dnsLookup,
      customFetcher,
      timeoutMs,
      skipRobotsCache: options.skipRobotsCache,
    });
    if (!robotsOk) {
      throw new Error("Target site disallows automated import in robots.txt.");
    }

    let status: number;
    let headers: Headers;
    let html: string;

    if (customFetcher) {
      const response = await customFetcher(currentTarget.url.toString(), {
        method: "GET",
        redirect: "manual",
        headers: {
          "User-Agent": userAgent,
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = response.status;
      headers = response.headers;
      if (status >= 300 && status < 400) {
        html = "";
      } else if (!response.ok) {
        throw new Error(`Source page returned HTTP ${status}.`);
      } else {
        const contentType = headers.get("content-type")?.toLowerCase() ?? "";
        if (
          contentType &&
          !contentType.includes("text/html") &&
          !contentType.includes("application/xhtml+xml") &&
          !contentType.includes("text/plain")
        ) {
          throw new Error(`Unsupported content type for import: ${contentType}`);
        }
        html = await readResponseTextWithCap(response, maxBytes);
      }
    } else {
      const pinnedRes = await executePinnedGet(currentTarget, {
        headers: {
          "User-Agent": userAgent,
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
        },
        timeoutMs,
        maxBytes,
      });
      status = pinnedRes.status;
      headers = pinnedRes.headers;
      html = pinnedRes.text;

      if (!(status >= 300 && status < 400)) {
        if (status < 200 || status >= 300) {
          throw new Error(`Source page returned HTTP ${status}.`);
        }
        const contentType = headers.get("content-type")?.toLowerCase() ?? "";
        if (
          contentType &&
          !contentType.includes("text/html") &&
          !contentType.includes("application/xhtml+xml") &&
          !contentType.includes("text/plain")
        ) {
          throw new Error(`Unsupported content type for import: ${contentType}`);
        }
      }
    }

    if (status >= 300 && status < 400) {
      const location = headers.get("location");
      if (!location) {
        throw new Error("Redirect response did not include a Location header.");
      }
      if (hop === maxRedirects) {
        throw new Error(`Exceeded maximum redirect limit (${maxRedirects}).`);
      }
      const nextUrl = new URL(location, currentTarget.url);
      currentTarget = await resolveAndAssertPublicUrl(nextUrl.toString(), dnsLookup);
      continue;
    }

    const linktreeDraft = tryParseLinktreeNextData(html, currentTarget.url, limits);
    if (linktreeDraft) {
      return linktreeDraft;
    }
    return parseGenericWebsiteHtml(html, currentTarget.url, limits);
  }

  throw new Error("Could not complete import after redirects.");
}
