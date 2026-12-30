import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { blocks, profiles } from "@/db/schema";
import {
  apiV1Error,
  apiV1Json,
  authenticateApiV1Request,
  isValidUuid,
  parseApiV1JsonBody,
} from "@/lib/api/v1-auth";
import { createApiV1Caller, handleApiV1Error } from "@/lib/api/v1-caller";
import { customStylesSchema, gateInputSchema } from "@/lib/schemas/bio";

const updateBlockBodySchema = z.object({
  tabId: z.string().uuid().optional().nullable(),
  title: z.string().trim().max(160).optional(),
  url: z
    .string()
    .url()
    .refine((value) => value.startsWith("https://") || value.startsWith("http://"), {
      message: "URL must start with http:// or https://",
    })
    .optional()
    .nullable(),
  layout: z.string().min(1).max(40).optional(),
  thumbnailUploadId: z.string().uuid().optional().nullable(),
  fileUploadId: z.string().uuid().optional().nullable(),
  parentFolderId: z.string().uuid().optional().nullable(),
  data: z.unknown().optional(),
  customStyles: customStylesSchema.optional().nullable(),
  gateConfig: gateInputSchema.optional().nullable(),
  publishAt: z.string().datetime().optional().nullable(),
  unpublishAt: z.string().datetime().optional().nullable(),
  orderKey: z.string().min(1).max(64).optional(),
  isHidden: z.boolean().optional(),
});

async function assertBlockBelongsToProfile(
  authCtx: { db: Parameters<typeof createApiV1Caller>[0]["db"]; workspace: { id: string } },
  profileId: string,
  blockId: string
): Promise<boolean> {
  const [match] = await authCtx.db
    .select({ id: blocks.id })
    .from(blocks)
    .innerJoin(profiles, eq(profiles.id, blocks.profileId))
    .where(
      and(
        eq(blocks.id, blockId),
        eq(blocks.profileId, profileId),
        eq(profiles.workspaceId, authCtx.workspace.id),
        isNull(blocks.deletedAt)
      )
    )
    .limit(1);
  return Boolean(match);
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ profileId: string; blockId: string }> }
): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "blocks:write",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const { profileId, blockId } = await context.params;
  if (!isValidUuid(profileId) || !isValidUuid(blockId)) {
    return apiV1Error(404, "not_found", "Block not found.", undefined, ctx.rateLimitHeaders);
  }

  if (!(await assertBlockBelongsToProfile(ctx, profileId, blockId))) {
    return apiV1Error(404, "not_found", "Block not found on this profile.", undefined, ctx.rateLimitHeaders);
  }

  const parsed = await parseApiV1JsonBody(
    request,
    updateBlockBodySchema,
    ctx.rateLimitHeaders
  );
  if (!parsed.ok) return parsed.response;

  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const updated = await caller.block.update({
      blockId,
      ...parsed.data,
    });
    return apiV1Json({ block: updated }, 200, ctx.rateLimitHeaders);
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ profileId: string; blockId: string }> }
): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "blocks:write",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const { profileId, blockId } = await context.params;
  if (!isValidUuid(profileId) || !isValidUuid(blockId)) {
    return apiV1Error(404, "not_found", "Block not found.", undefined, ctx.rateLimitHeaders);
  }

  if (!(await assertBlockBelongsToProfile(ctx, profileId, blockId))) {
    return apiV1Error(404, "not_found", "Block not found on this profile.", undefined, ctx.rateLimitHeaders);
  }

  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const result = await caller.block.delete({ blockId });
    return apiV1Json(result, 200, ctx.rateLimitHeaders);
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}
