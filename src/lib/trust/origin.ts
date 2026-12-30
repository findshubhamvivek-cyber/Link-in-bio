import { getEnv } from "@/config/env";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function extractHostWithoutPort(rawHost: string): string {
  const first = rawHost.split(",")[0]?.trim().toLowerCase() ?? "";
  if (!first) return "";
  if (first.startsWith("[")) {
    const closeBracket = first.indexOf("]");
    return closeBracket > 0 ? first.slice(1, closeBracket) : first;
  }
  const firstColon = first.indexOf(":");
  const lastColon = first.lastIndexOf(":");
  if (firstColon !== -1 && firstColon === lastColon) {
    return first.slice(0, firstColon);
  }
  return first;
}

function buildAllowedOrigins(): Set<string> {
  const env = getEnv();
  const allowed = new Set<string>();
  for (const rawUrl of [env.APP_URL, env.PUBLIC_URL, env.BETTER_AUTH_URL]) {
    try {
      allowed.add(new URL(rawUrl).origin.toLowerCase());
    } catch {
      // Skip malformed URL
    }
  }
  return allowed;
}

function isOriginTrusted(originHeader: string, request: Request): boolean {
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }

  const normalizedOrigin = parsedOrigin.origin.toLowerCase();
  const allowedOrigins = buildAllowedOrigins();
  if (allowedOrigins.has(normalizedOrigin)) {
    return true;
  }

  // Allow loopback dev hosts only when scheme and host:port match the request
  const originHostname = extractHostWithoutPort(parsedOrigin.hostname);
  if (LOOPBACK_HOSTS.has(originHostname)) {
    const rawReqHost =
      request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
    const firstReqHost = rawReqHost.split(",")[0]?.trim().toLowerCase() ?? "";
    const reqProto = (
      request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() ||
      (() => {
        try {
          return new URL(request.url).protocol.replace(":", "").toLowerCase();
        } catch {
          return "http";
        }
      })()
    );
    if (
      firstReqHost &&
      parsedOrigin.host.toLowerCase() === firstReqHost &&
      parsedOrigin.protocol === `${reqProto}:`
    ) {
      return true;
    }
  }

  return false;
}

export function isTrustedMutationOrigin(request: Request): boolean {
  const fetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (fetchSite === "cross-site") {
    return false;
  }

  const originHeader = request.headers.get("origin");
  if (originHeader) {
    return isOriginTrusted(originHeader, request);
  }

  const refererHeader = request.headers.get("referer");
  if (refererHeader) {
    try {
      const refererOrigin = new URL(refererHeader).origin;
      return isOriginTrusted(refererOrigin, request);
    } catch {
      return false;
    }
  }

  // Neither Origin nor Referer present and not marked cross-site (e.g. non-browser clients)
  return true;
}
