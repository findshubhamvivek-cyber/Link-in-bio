import { NextResponse, type NextRequest } from "next/server";
import {
  buildPathnameSlugRegex,
  getSlugBoundsFromProcessEnv,
} from "@/config/slug-policy";

const APP_ONLY_PREFIXES = [
  "/login",
  "/signup",
  "/dashboard",
  "/admin",
  "/claim",
  "/settings",
  "/billing",
];

// Paths that must always pass through on any host (including custom domains)
const UNIVERSAL_PASSTHROUGH_PREFIXES = [
  "/_next",
  "/api/e",
  "/api/public",
  "/api/health",
  "/custom-host",
  "/ll-chat.js",
  "/icon.svg",
  "/favicon.ico",
];

// SaaS routes valid on APP_HOST / PUBLIC_HOST / loopback, but never leaked on custom domains
const PLATFORM_SYSTEM_PREFIXES = [
  "/api",
  "/bio",
  "/p",
  "/q",
  "/s",
  "/support",
  "/pricing",
  "/tools",
  "/privacy",
  "/terms",
  "/robots.txt",
  "/sitemap.xml",
];

const APP_SHORTCUT_REDIRECTS: Record<string, string> = {
  "/settings": "/dashboard?tab=settings",
  "/billing": "/dashboard?tab=billing",
};

export function stripPort(hostHeader: string | null): string {
  if (!hostHeader) return "";
  const first = hostHeader.split(",")[0]?.trim().toLowerCase() ?? "";
  if (!first) return "";

  // Bracketed IPv6 e.g. "[::1]:3000" or "[::1]"
  if (first.startsWith("[")) {
    const closeBracket = first.indexOf("]");
    return closeBracket > 0 ? first.slice(1, closeBracket) : first;
  }

  // IPv4/hostname with optional single :port (do not split bare IPv6 with multiple colons)
  const firstColon = first.indexOf(":");
  const lastColon = first.lastIndexOf(":");
  if (firstColon !== -1 && firstColon === lastColon) {
    return first.slice(0, firstColon);
  }
  return first;
}

function matchesPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function buildPathnameSubrouteRegex(): RegExp {
  const bounds = getSlugBoundsFromProcessEnv();
  const innerMin = Math.max(0, bounds.minLength - 2);
  const innerMax = Math.max(innerMin, bounds.maxLength - 2);
  return new RegExp(
    `^\\/([a-zA-Z0-9][a-zA-Z0-9_-]{${innerMin},${innerMax}}[a-zA-Z0-9])\\/([a-zA-Z0-9][a-zA-Z0-9-]{0,31})$`
  );
}

function rewriteBioWithOptionalRscBypass(
  request: NextRequest,
  rewriteUrl: URL,
  isRsc: boolean
) {
  if (isRsc) {
    const forwardedHeaders = new Headers(request.headers);
    forwardedHeaders.delete("rsc");
    forwardedHeaders.set("x-ll-rsc-bypass", "1");
    const response = NextResponse.rewrite(rewriteUrl, {
      request: { headers: forwardedHeaders },
    });
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("X-RSC-Bypass", "1");
    return response;
  }
  return NextResponse.rewrite(rewriteUrl);
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (pathname === "/_e") {
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = "/api/e";
    return NextResponse.rewrite(rewriteUrl);
  }

  if (matchesPrefix(pathname, UNIVERSAL_PASSTHROUGH_PREFIXES)) {
    return NextResponse.next();
  }

  const requestHost = stripPort(
    request.headers.get("x-forwarded-host") ?? request.headers.get("host")
  );
  const appHost = stripPort(process.env.APP_HOST ?? "");
  const publicHost = stripPort(process.env.PUBLIC_HOST ?? "");
  const appOrigin = (process.env.APP_URL ?? "").replace(/\/$/, "");
  const publicOrigin = (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");

  const isAppHost = Boolean(appHost) && requestHost === appHost;
  const isPublicHost = Boolean(publicHost) && requestHost === publicHost;
  const isLoopbackHost =
    !requestHost ||
    requestHost === "localhost" ||
    requestHost === "127.0.0.1" ||
    requestHost === "::1";

  const isRsc =
    Boolean(request.headers.get("rsc")) || request.nextUrl.searchParams.has("_rsc");

  // Zero-IO custom domain routing: runs BEFORE SaaS system routes so custom domains
  // never leak /pricing, /support, /claim, /s, /q, or /api/trpc.
  if (!isAppHost && !isPublicHost && !isLoopbackHost) {
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = "/custom-host";
    const forwardedHeaders = new Headers(request.headers);
    forwardedHeaders.set("x-ll-custom-host", requestHost);
    forwardedHeaders.set("x-ll-custom-path", pathname);
    if (isRsc) {
      forwardedHeaders.delete("rsc");
      forwardedHeaders.set("x-ll-rsc-bypass", "1");
    }
    const response = NextResponse.rewrite(rewriteUrl, {
      request: { headers: forwardedHeaders },
    });
    if (isRsc) {
      response.headers.set("Cache-Control", "private, no-store");
      response.headers.set("X-RSC-Bypass", "1");
    }
    return response;
  }

  // App host always sets private, no-store and redirects root/shortcut paths
  if (isAppHost) {
    if (pathname === "/") {
      const redirect = NextResponse.redirect(new URL("/dashboard", request.url));
      redirect.headers.set("Cache-Control", "private, no-store");
      return redirect;
    }
    const shortcutTarget = APP_SHORTCUT_REDIRECTS[pathname];
    if (shortcutTarget) {
      const redirect = NextResponse.redirect(new URL(shortcutTarget, request.url));
      redirect.headers.set("Cache-Control", "private, no-store");
      return redirect;
    }
    const response = NextResponse.next();
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  // Shortcut redirects on loopback as well
  const loopbackShortcut = isLoopbackHost ? APP_SHORTCUT_REDIRECTS[pathname] : undefined;
  if (loopbackShortcut) {
    const redirect = NextResponse.redirect(new URL(loopbackShortcut, request.url));
    redirect.headers.set("Cache-Control", "private, no-store");
    return redirect;
  }

  if (matchesPrefix(pathname, PLATFORM_SYSTEM_PREFIXES)) {
    return NextResponse.next();
  }

  // Redirect app-only routes (including /claim/*) from PUBLIC_HOST to APP_URL
  if (isPublicHost && matchesPrefix(pathname, APP_ONLY_PREFIXES) && appOrigin) {
    const shortcutTarget = APP_SHORTCUT_REDIRECTS[pathname];
    if (shortcutTarget) {
      return NextResponse.redirect(`${appOrigin}${shortcutTarget}`);
    }
    return NextResponse.redirect(`${appOrigin}${pathname}${search}`);
  }

  if (!matchesPrefix(pathname, APP_ONLY_PREFIXES)) {
    const slugRegex = buildPathnameSlugRegex();
    const slugMatch = slugRegex.exec(pathname);
    if (slugMatch?.[1]) {
      const rewriteUrl = request.nextUrl.clone();
      rewriteUrl.pathname = `/bio/${slugMatch[1].toLowerCase()}`;
      return rewriteBioWithOptionalRscBypass(request, rewriteUrl, isRsc);
    }

    const subrouteRegex = buildPathnameSubrouteRegex();
    const subMatch = subrouteRegex.exec(pathname);
    if (subMatch?.[1] && subMatch?.[2]) {
      const slug = subMatch[1].toLowerCase();
      const sub = subMatch[2].toLowerCase();
      const rewriteUrl = request.nextUrl.clone();
      if (sub === "vcf") {
        rewriteUrl.pathname = `/bio/${slug}/vcf`;
        return NextResponse.rewrite(rewriteUrl);
      }
      rewriteUrl.pathname = `/bio/${slug}`;
      rewriteUrl.searchParams.set("tab", sub);
      return rewriteBioWithOptionalRscBypass(request, rewriteUrl, isRsc);
    }
  }

  if (isPublicHost && pathname === "/" && publicOrigin) {
    const response = NextResponse.next();
    if (isRsc) {
      response.headers.set("Cache-Control", "private, no-store");
      response.headers.set("X-RSC-Bypass", "1");
    }
    return response;
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"],
};
