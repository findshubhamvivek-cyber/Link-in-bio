import { lookup } from "node:dns/promises";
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

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const withoutZone = cleaned.split("%")[0] ?? cleaned;
  const family = isIP(withoutZone);
  if (family === 4) {
    return isPrivateIpv4(withoutZone);
  }
  if (family === 6) {
    if (withoutZone === "::" || withoutZone === "::1") return true;
    // IPv4-mapped IPv6 (::ffff:a.b.c.d or hex ::ffff:7f00:1)
    if (withoutZone.startsWith("::ffff:")) {
      const tail = withoutZone.slice(7);
      if (isIP(tail) === 4) {
        return isPrivateIpv4(tail);
      }
      const hexParts = tail.split(":");
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0], 16);
        const lo = Number.parseInt(hexParts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
          return isPrivateIpv4(ipv4);
        }
      }
      return true;
    }
    const firstHextet = Number.parseInt(withoutZone.split(":")[0] || "0", 16);
    if (!Number.isFinite(firstHextet)) return true;
    // fc00::/7 ULA, fe80::/10 link-local, ff00::/8 multicast, 0000::/8 unspecified/embedded
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    if ((firstHextet & 0xff00) === 0xff00) return true;
    if (firstHextet === 0) return true;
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

export async function assertPublicUrlAndResolve(
  rawUrl: string,
  dnsLookup: DnsLookupFn = (hostname) => lookup(hostname, { all: true })
): Promise<URL> {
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
  if (isIP(strippedHost) !== 0) {
    if (isPrivateOrReservedIp(strippedHost)) {
      throw new Error("Private or reserved IP addresses are blocked.");
    }
    return parsed;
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

  return parsed;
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

export function isPathAllowedByRobots(
  robotsTxt: string,
  pathname: string,
  botName: string
): boolean {
  const lines = robotsTxt.split(/\r?\n/);
  let currentGroupApplies = false;
  const disallows: string[] = [];
  const allows: string[] = [];
  const lowerBot = botName.toLowerCase();

  for (const rawLine of lines) {
    const line = rawLine.split("#")[0]?.trim() ?? "";
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const directive = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (directive === "user-agent") {
      const agent = value.toLowerCase();
      currentGroupApplies = agent === "*" || lowerBot.includes(agent);
    } else if (currentGroupApplies && directive === "disallow" && value) {
      disallows.push(value);
    } else if (currentGroupApplies && directive === "allow" && value) {
      allows.push(value);
    }
  }

  let bestDisallowLen = -1;
  for (const rule of disallows) {
    if (pathname.startsWith(rule) && rule.length > bestDisallowLen) {
      bestDisallowLen = rule.length;
    }
  }
  if (bestDisallowLen < 0) return true;

  let bestAllowLen = -1;
  for (const rule of allows) {
    if (pathname.startsWith(rule) && rule.length > bestAllowLen) {
      bestAllowLen = rule.length;
    }
  }
  return bestAllowLen >= bestDisallowLen;
}

async function checkRobotsAllowed(
  targetUrl: URL,
  userAgent: string,
  botToken: string,
  options: {
    dnsLookup: DnsLookupFn;
    fetcher: typeof fetch;
    timeoutMs: number;
    skipRobotsCache?: boolean;
  }
): Promise<boolean> {
  const cacheKey = `robots:${sha256Hex(targetUrl.origin)}`;
  let robotsBody: string | null = null;

  if (!options.skipRobotsCache) {
    try {
      robotsBody = await getCacheRedis().get(cacheKey);
    } catch {
      robotsBody = null;
    }
  }

  if (robotsBody === null) {
    try {
      const robotsUrl = new URL("/robots.txt", targetUrl.origin);
      await assertPublicUrlAndResolve(robotsUrl.toString(), options.dnsLookup);
      const res = await options.fetcher(robotsUrl.toString(), {
        method: "GET",
        redirect: "manual",
        headers: { "User-Agent": userAgent },
        signal: AbortSignal.timeout(Math.min(options.timeoutMs, 3000)),
      });
      robotsBody = res.ok ? await readResponseTextWithCap(res, 131_072) : "";
    } catch {
      robotsBody = "";
    }

    if (!options.skipRobotsCache) {
      try {
        const env = getEnv();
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
  return isPathAllowedByRobots(robotsBody, targetUrl.pathname || "/", botToken);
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
    .replace(/^-+|-+$/g, "")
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

function tryParseLinktreeNextData(html: string, finalUrl: URL): ImportedProfileDraft | null {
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
      if (!seenUrls.has(social.url) && socials.length < 15) {
        seenUrls.add(social.url);
        socials.push({ platform, url: social.url });
      }
    }

    for (const link of rawLinks) {
      if (!link.url) continue;
      if (!link.url.startsWith("https://") && !link.url.startsWith("http://")) continue;
      if (seenUrls.has(link.url)) continue;
      seenUrls.add(link.url);
      if (links.length < 20) {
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

function parseGenericWebsiteHtml(html: string, finalUrl: URL): ImportedProfileDraft {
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
    if (socialPlatform && socials.length < 15) {
      socials.push({ platform: socialPlatform, url: resolvedHref });
      continue;
    }

    if (
      (resolvedHref.startsWith("https://") || resolvedHref.startsWith("http://")) &&
      links.length < 20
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
 * Enforces DNS private-IP blocking on initial URL & every redirect hop, robots.txt,
 * identifying User-Agent, 5s timeout, and 2 MB body cap.
 */
export async function importProfileFromUrl(
  rawUrl: string,
  options: ImportUrlOptions = {}
): Promise<ImportedProfileDraft> {
  const env = getEnv();
  const dnsLookup = options.dnsLookup ?? ((hostname) => lookup(hostname, { all: true }));
  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = options.timeoutMs ?? env.IMPORTER_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? env.IMPORTER_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? env.IMPORTER_MAX_REDIRECTS;
  const botToken = `${env.APP_NAME.replace(/\s+/g, "")}Importer`;
  const userAgent = `${botToken}/1.0 (+${env.PUBLIC_URL.replace(/\/$/, "")}/support)`;

  let currentUrl = await assertPublicUrlAndResolve(rawUrl, dnsLookup);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const robotsOk = await checkRobotsAllowed(currentUrl, userAgent, botToken, {
      dnsLookup,
      fetcher,
      timeoutMs,
      skipRobotsCache: options.skipRobotsCache,
    });
    if (!robotsOk) {
      throw new Error("Target site disallows automated import in robots.txt.");
    }

    const response = await fetcher(currentUrl.toString(), {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": userAgent,
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error("Redirect response did not include a Location header.");
      }
      if (hop === maxRedirects) {
        throw new Error(`Exceeded maximum redirect limit (${maxRedirects}).`);
      }
      const nextUrl = new URL(location, currentUrl);
      currentUrl = await assertPublicUrlAndResolve(nextUrl.toString(), dnsLookup);
      continue;
    }

    if (!response.ok) {
      throw new Error(`Source page returned HTTP ${response.status}.`);
    }

    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (
      contentType &&
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml") &&
      !contentType.includes("text/plain")
    ) {
      throw new Error(`Unsupported content type for import: ${contentType}`);
    }

    const html = await readResponseTextWithCap(response, maxBytes);
    const linktreeDraft = tryParseLinktreeNextData(html, currentUrl);
    if (linktreeDraft) {
      return linktreeDraft;
    }
    return parseGenericWebsiteHtml(html, currentUrl);
  }

  throw new Error("Could not complete import after redirects.");
}
