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
  "/settings",
  "/billing",
];
const SYSTEM_PREFIXES = [
  "/api",
  "/_next",
  "/_e",
  "/bio",
  "/p",
  "/q",
  "/s",
  "/custom-host",
  "/claim",
  "/support",
  "/pricing",
  "/privacy",
  "/terms",
  "/icon.svg",
  "/favicon.ico",
  "/robots.txt",
  "/sitemap.xml",
];

function stripPort(hostHeader: string | null): string {
  if (!hostHeader) return "";
  return hostHeader.split(":")[0]?.trim().toLowerCase() ?? "";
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

  if (matchesPrefix(pathname, SYSTEM_PREFIXES)) {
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
    requestHost === "::1" ||
    requestHost === "[::1]";

  const isRsc =
    Boolean(request.headers.get("rsc")) || request.nextUrl.searchParams.has("_rsc");

  // Zero-IO custom domain routing: synchronously rewrite unknown hosts to /custom-host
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

  if (isAppHost) {
    if (pathname === "/") {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }
    const response = NextResponse.next();
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  if (isPublicHost && matchesPrefix(pathname, APP_ONLY_PREFIXES) && appOrigin) {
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
