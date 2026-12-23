import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { NextResponse } from "next/server";
import { isTrustedMutationOrigin } from "@/lib/trust/origin";
import { createTRPCContext } from "@/server/trpc/init";
import { appRouter } from "@/server/trpc/root";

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
