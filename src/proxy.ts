import { NextResponse, type NextRequest } from "next/server";

const APP_ONLY_PREFIXES = ["/login", "/signup", "/dashboard", "/admin", "/settings", "/billing"];
const SYSTEM_PREFIXES = [
  "/api",
  "/_next",
  "/bio",
  "/p",
  "/claim",
  "/favicon.ico",
  "/robots.txt",
  "/sitemap.xml",
];
const SINGLE_SEGMENT_SLUG_REGEX = /^\/([a-zA-Z0-9][a-zA-Z0-9_-]{1,38}[a-zA-Z0-9])$/;

function stripPort(hostHeader: string | null): string {
  if (!hostHeader) return "";
  return hostHeader.split(":")[0]?.trim().toLowerCase() ?? "";
}

function matchesPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (matchesPrefix(pathname, SYSTEM_PREFIXES)) {
    return NextResponse.next();
  }

  const requestHost = stripPort(request.headers.get("x-forwarded-host") ?? request.headers.get("host"));
  const appHost = stripPort(process.env.APP_HOST ?? "");
  const publicHost = stripPort(process.env.PUBLIC_HOST ?? "");
  const appOrigin = (process.env.APP_URL ?? "").replace(/\/$/, "");
  const publicOrigin = (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");

  const isAppHost = Boolean(appHost) && requestHost === appHost;
  const isPublicHost = Boolean(publicHost) && requestHost === publicHost;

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
    const slugMatch = SINGLE_SEGMENT_SLUG_REGEX.exec(pathname);
    if (slugMatch?.[1]) {
      const rewriteUrl = request.nextUrl.clone();
      rewriteUrl.pathname = `/bio/${slugMatch[1].toLowerCase()}`;
      return NextResponse.rewrite(rewriteUrl);
    }
  }

  if (isPublicHost && pathname === "/" && publicOrigin) {
    return NextResponse.next();
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
