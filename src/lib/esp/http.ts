import * as http from "node:http";
import * as https from "node:https";
import { isIP } from "node:net";
import { getEnv } from "@/config/env";
import {
  resolveAndAssertPublicUrl,
  type DnsLookupFn,
  type ResolvedPublicTarget,
} from "@/lib/growth/importer";

export interface PinnedJsonRequestInput {
  url: string;
  method: "GET" | "POST" | "PUT";
  headers: Record<string, string>;
  body?: string;
  requireHttps?: boolean;
  validatePublicHost?: boolean;
  rejectPlatformHosts?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  dnsLookup?: DnsLookupFn;
  fetcher?: typeof fetch;
}

export interface PinnedJsonResponse {
  status: number;
  ok: boolean;
  bodySnippet: string;
  redirectBlocked: boolean;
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

/**
 * Strictly validates a custom webhook destination URL:
 * - HTTPS only (port 443 only), no embedded credentials
 * - Blocks platform hosts (APP_HOST / PUBLIC_HOST / APP_URL / PUBLIC_URL) to prevent self-DoS loops
 * - Resolves DNS and blocks all private, loopback, link-local, metadata, NAT64, Teredo, 6to4, and reserved IPs
 */
export async function assertSafeWebhookUrl(
  rawUrl: string,
  dnsLookup?: DnsLookupFn
): Promise<ResolvedPublicTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Webhook URL must be a valid https:// URL.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Custom webhook URLs must use https://.");
  }

  if (parsed.username || parsed.password) {
    throw new Error("Webhook URLs containing embedded credentials are not allowed.");
  }

  if (parsed.port && parsed.port !== "443") {
    throw new Error("Custom webhook URLs may only target standard HTTPS port 443.");
  }

  const normalizedHostname = normalizeHostWithoutPort(parsed.hostname);
  const platformHosts = getPlatformHostnames();
  if (platformHosts.has(normalizedHostname)) {
    throw new Error("Custom webhook URLs cannot target this platform's own hostnames.");
  }

  return resolveAndAssertPublicUrl(parsed.toString(), dnsLookup);
}

async function readBoundedFetchText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text().catch(() => "");
    return text.slice(0, maxBytes);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

function executePinnedNodeRequest(
  target: ResolvedPublicTarget,
  input: {
    method: "GET" | "POST" | "PUT";
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
    maxResponseBytes: number;
  }
): Promise<PinnedJsonResponse> {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.protocol === "https:";
    const transport = isHttps ? https : http;
    let settled = false;

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const finishResolve = (val: PinnedJsonResponse) => {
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

    const bodyBuf = input.body !== undefined ? Buffer.from(input.body, "utf8") : null;
    const headers: Record<string, string> = {
      Host: target.url.host,
      ...input.headers,
    };
    if (bodyBuf !== null) {
      headers["Content-Length"] = String(bodyBuf.byteLength);
    }

    const reqOptions: https.RequestOptions = {
      protocol: target.url.protocol,
      hostname: target.url.hostname,
      port,
      path: `${target.url.pathname}${target.url.search}`,
      method: input.method,
      headers,
      lookup: pinnedLookup,
      ...(isHttps && isIP(target.url.hostname) === 0
        ? { servername: target.url.hostname }
        : {}),
    };

    const req = transport.request(reqOptions, (res) => {
      const status = res.statusCode ?? 0;

      // Never follow redirects on secret-bearing ESP / webhook deliveries
      if (status >= 300 && status < 400) {
        res.resume();
        finishResolve({
          status,
          ok: false,
          bodySnippet: "Redirect responses (3xx) are blocked for security.",
          redirectBlocked: true,
        });
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      let truncated = false;

      res.on("data", (chunk: Buffer) => {
        if (truncated) return;
        const remaining = input.maxResponseBytes - total;
        if (chunk.byteLength >= remaining) {
          if (remaining > 0) {
            chunks.push(chunk.subarray(0, remaining));
            total += remaining;
          }
          truncated = true;
          res.destroy();
          const bodyText = Buffer.concat(chunks).toString("utf8").trim();
          finishResolve({
            status,
            ok: status >= 200 && status < 300,
            bodySnippet: bodyText.slice(0, 500),
            redirectBlocked: false,
          });
          return;
        }
        chunks.push(chunk);
        total += chunk.byteLength;
      });

      res.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8").trim();
        finishResolve({
          status,
          ok: status >= 200 && status < 300,
          bodySnippet: bodyText.slice(0, 500),
          redirectBlocked: false,
        });
      });

      res.on("error", (err) => {
        if (!settled) {
          finishReject(err);
        }
      });
    });

    const timeoutHandle = setTimeout(() => {
      req.destroy(new Error(`Outbound ESP request timed out after ${input.timeoutMs}ms.`));
    }, input.timeoutMs);

    req.on("close", () => {
      clearTimeout(timeoutHandle);
    });

    req.on("error", (err) => {
      clearTimeout(timeoutHandle);
      finishReject(err);
    });

    if (bodyBuf !== null) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

/**
 * Executes an outbound ESP/webhook HTTP request with strict SSRF protection:
 * - Optional DNS resolution & public-IP validation + socket IP pinning
 * - Zero HTTP 3xx redirect following
 * - Bounded timeout and streaming response byte limit
 */
export async function executePinnedJsonRequest(
  input: PinnedJsonRequestInput
): Promise<PinnedJsonResponse> {
  const env = getEnv();
  const timeoutMs = input.timeoutMs ?? env.ESP_DELIVERY_TIMEOUT_MS;
  const maxResponseBytes = input.maxResponseBytes ?? env.ESP_MAX_RESPONSE_BYTES;
  const requireHttps = input.requireHttps ?? true;
  const validatePublicHost = input.validatePublicHost ?? true;
  const rejectPlatformHosts = input.rejectPlatformHosts ?? false;

  let resolvedTarget: ResolvedPublicTarget | null = null;
  if (validatePublicHost || !input.fetcher) {
    if (rejectPlatformHosts) {
      resolvedTarget = await assertSafeWebhookUrl(input.url, input.dnsLookup);
    } else {
      const target = await resolveAndAssertPublicUrl(input.url, input.dnsLookup);
      if (requireHttps && target.url.protocol !== "https:") {
        throw new Error("Outbound ESP endpoint must use https://.");
      }
      resolvedTarget = target;
    }
  } else {
    const parsed = new URL(input.url);
    if (requireHttps && parsed.protocol !== "https:") {
      throw new Error("Outbound ESP endpoint must use https://.");
    }
  }

  if (input.fetcher) {
    const response = await input.fetcher(input.url, {
      method: input.method,
      headers: input.headers,
      ...(input.body !== undefined ? { body: input.body } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });

    const status = response.status;
    if (status >= 300 && status < 400) {
      return {
        status,
        ok: false,
        bodySnippet: "Redirect responses (3xx) are blocked for security.",
        redirectBlocked: true,
      };
    }

    const bodyText = (await readBoundedFetchText(response, maxResponseBytes)).trim();
    return {
      status,
      ok: status >= 200 && status < 300,
      bodySnippet: bodyText.slice(0, 500),
      redirectBlocked: false,
    };
  }

  if (!resolvedTarget) {
    throw new Error("Could not resolve target host for outbound ESP request.");
  }

  return executePinnedNodeRequest(resolvedTarget, {
    method: input.method,
    headers: input.headers,
    body: input.body,
    timeoutMs,
    maxResponseBytes,
  });
}
