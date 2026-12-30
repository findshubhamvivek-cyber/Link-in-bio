import { headers } from "next/headers";
import { buildApiV1OpenApiSpec } from "@/lib/api/openapi";

export async function GET(): Promise<Response> {
  // Access headers() so Next.js treats this route as runtime-dynamic (secret-free Docker build safe)
  await headers();
  const spec = buildApiV1OpenApiSpec();
  return Response.json(spec, {
    status: 200,
    headers: {
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
