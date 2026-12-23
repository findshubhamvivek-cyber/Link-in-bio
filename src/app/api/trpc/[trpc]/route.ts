import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { NextResponse } from "next/server";
import { getEnv } from "@/config/env";
import { createTRPCContext } from "@/server/trpc/init";
import { appRouter } from "@/server/trpc/root";

function isTrustedMutationOrigin(request: Request): boolean {
  const originHeader = request.headers.get("origin");
  if (!originHeader) {
    return true;
  }

  let originHost: string;
  try {
    const parsedOrigin = new URL(originHeader);
    originHost = parsedOrigin.host.toLowerCase();
  } catch {
    return false;
  }

  const requestHost = (
    request.headers.get("x-forwarded-host") ??
    request.headers.get("host") ??
    ""
  ).toLowerCase();
  if (requestHost && originHost === requestHost) {
    return true;
  }

  const env = getEnv();
  const allowedOrigins = new Set(
    [env.APP_URL, env.PUBLIC_URL, env.BETTER_AUTH_URL].map((u) => new URL(u).origin)
  );
  return allowedOrigins.has(originHeader);
}

async function handler(request: Request) {
  if (request.method === "POST" && !isTrustedMutationOrigin(request)) {
    return NextResponse.json(
      { error: "Cross-site mutation rejected." },
      { status: 403, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const response = await fetchRequestHandler({
    endpoint: "/api/trpc",
    req: request,
    router: appRouter,
    createContext: () => createTRPCContext({ headers: request.headers }),
  });

  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export { handler as GET, handler as POST };
