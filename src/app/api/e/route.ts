import { ingestAnalyticsBeacon } from "@/lib/analytics/beacon";

const NO_CONTENT_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
};

/**
 * Internal handler for the neutral analytics beacon endpoint (`/_e`, rewritten in proxy.ts).
 * Zero auth, zero DB queries, zero cookies — pushes deduplicated events to redis-queue only.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const text = await request.text();
    if (text && text.length <= 2048) {
      const payload: unknown = JSON.parse(text);
      await ingestAnalyticsBeacon({
        rawPayload: payload,
        headers: request.headers,
      });
    }
  } catch {
    // Beacons always fail silently with 204 so public pages never stall or surface errors
  }

  return new Response(null, {
    status: 204,
    headers: NO_CONTENT_HEADERS,
  });
}
