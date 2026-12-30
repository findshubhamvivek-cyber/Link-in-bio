import { getEnv } from "@/config/env";
import { ingestAnalyticsBeacon } from "@/lib/analytics/beacon";
import { readBoundedTextBody } from "@/lib/blocks/public-access";

const NO_CONTENT_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
};

/**
 * Internal handler for the neutral analytics beacon endpoint (`/_e`, rewritten in proxy.ts).
 * Zero auth, zero DB queries, zero cookies — pushes deduplicated events to redis-queue only.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const env = getEnv();
    const bodyRead = await readBoundedTextBody(request, env.ANALYTICS_BEACON_MAX_BYTES);
    if (bodyRead.ok && bodyRead.text) {
      const payload: unknown = JSON.parse(bodyRead.text);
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
