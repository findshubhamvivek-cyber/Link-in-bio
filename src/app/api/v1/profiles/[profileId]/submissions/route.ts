import { and, desc, eq, lt, type SQL } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { formSubmissions, profiles } from "@/db/schema";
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
    requiredScope: "forms:read",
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

  const env = getEnv();
  const url = new URL(request.url);
  const rawLimit = url.searchParams.get("limit");
  let limit = env.API_V1_DEFAULT_PAGE_SIZE;
  if (rawLimit !== null) {
    const parsedLimit = Number.parseInt(rawLimit, 10);
    if (
      !Number.isInteger(parsedLimit) ||
      parsedLimit < 1 ||
      parsedLimit > env.API_V1_MAX_PAGE_SIZE
    ) {
      return apiV1Error(
        400,
        "validation_error",
        `Query parameter \`limit\` must be between 1 and ${env.API_V1_MAX_PAGE_SIZE}.`,
        undefined,
        ctx.rateLimitHeaders
      );
    }
    limit = parsedLimit;
  }

  const rawCursor = url.searchParams.get("cursor");
  let cursorDate: Date | null = null;
  if (rawCursor !== null && rawCursor.trim().length > 0) {
    const parsedDate = new Date(rawCursor);
    if (Number.isNaN(parsedDate.getTime())) {
      return apiV1Error(
        400,
        "validation_error",
        "Query parameter `cursor` must be a valid ISO-8601 timestamp.",
        undefined,
        ctx.rateLimitHeaders
      );
    }
    cursorDate = parsedDate;
  }

  const blockIdParam = url.searchParams.get("blockId");
  if (blockIdParam && !isValidUuid(blockIdParam)) {
    return apiV1Error(
      400,
      "validation_error",
      "Query parameter `blockId` must be a valid UUID.",
      undefined,
      ctx.rateLimitHeaders
    );
  }

  const conditions: SQL[] = [
    eq(formSubmissions.profileId, profile.id),
    eq(formSubmissions.workspaceId, ctx.workspace.id),
  ];
  if (blockIdParam) {
    conditions.push(eq(formSubmissions.blockId, blockIdParam));
  }
  if (cursorDate) {
    conditions.push(lt(formSubmissions.createdAt, cursorDate));
  }

  const rows = await ctx.db
    .select({
      id: formSubmissions.id,
      blockId: formSubmissions.blockId,
      email: formSubmissions.email,
      answers: formSubmissions.answers,
      sourceType: formSubmissions.sourceType,
      createdAt: formSubmissions.createdAt,
    })
    .from(formSubmissions)
    .where(and(...conditions))
    .orderBy(desc(formSubmissions.createdAt))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageItems = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore
    ? pageItems[pageItems.length - 1]?.createdAt.toISOString() ?? null
    : null;

  return apiV1Json(
    {
      submissions: pageItems.map((row) => ({
        id: row.id,
        blockId: row.blockId,
        email: row.email,
        answers: row.answers,
        sourceType: row.sourceType,
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor,
    },
    200,
    ctx.rateLimitHeaders
  );
}
