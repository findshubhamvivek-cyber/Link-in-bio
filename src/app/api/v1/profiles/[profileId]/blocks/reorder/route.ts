import { z } from "zod";
import {
  apiV1Error,
  apiV1Json,
  authenticateApiV1Request,
  isValidUuid,
  parseApiV1JsonBody,
} from "@/lib/api/v1-auth";
import { createApiV1Caller, handleApiV1Error } from "@/lib/api/v1-caller";

const reorderBlocksBodySchema = z.object({
  orderedBlockIds: z.array(z.string().uuid()).min(1).max(200),
  parentFolderId: z.string().uuid().optional().nullable(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ profileId: string }> }
): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "blocks:write",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const { profileId } = await context.params;
  if (!isValidUuid(profileId)) {
    return apiV1Error(404, "not_found", "Profile not found.", undefined, ctx.rateLimitHeaders);
  }

  const parsed = await parseApiV1JsonBody(
    request,
    reorderBlocksBodySchema,
    ctx.rateLimitHeaders
  );
  if (!parsed.ok) return parsed.response;

  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const result = await caller.block.reorder({
      profileId,
      orderedBlockIds: parsed.data.orderedBlockIds,
      parentFolderId: parsed.data.parentFolderId ?? null,
    });
    return apiV1Json(result, 200, ctx.rateLimitHeaders);
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}
