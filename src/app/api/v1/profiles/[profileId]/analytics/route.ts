import { and, eq } from "drizzle-orm";
import { profiles } from "@/db/schema";
import { getProfileAnalytics } from "@/lib/analytics/pipeline";
import {
  apiV1Error,
  apiV1Json,
  authenticateApiV1Request,
  isValidUuid,
} from "@/lib/api/v1-auth";

export async function GET(
  request: Request,
  context: { params: Promise<{ profileId: string }> }
): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "analytics:read",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const { profileId } = await context.params;
  if (!isValidUuid(profileId)) {
    return apiV1Error(404, "not_found", "Profile not found.", undefined, ctx.rateLimitHeaders);
  }

  const [profile] = await ctx.db
    .select({ id: profiles.id })
    .from(profiles)
    .where(and(eq(profiles.id, profileId), eq(profiles.workspaceId, ctx.workspace.id)))
    .limit(1);

  if (!profile) {
    return apiV1Error(404, "not_found", "Profile not found.", undefined, ctx.rateLimitHeaders);
  }

  const url = new URL(request.url);
  const rawDays = url.searchParams.get("days");
  let days = 30;
  if (rawDays !== null) {
    const parsedDays = Number.parseInt(rawDays, 10);
    if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 90) {
      return apiV1Error(
        400,
        "validation_error",
        "Query parameter `days` must be an integer between 1 and 90.",
        undefined,
        ctx.rateLimitHeaders
      );
    }
    days = parsedDays;
  }

  const analytics = await getProfileAnalytics({
    db: ctx.db,
    profileId: profile.id,
    days,
    timezone: ctx.owner.timezone,
    isLite: ctx.isLiteMode,
    now: ctx.now,
  });

  return apiV1Json({ analytics }, 200, ctx.rateLimitHeaders);
}
