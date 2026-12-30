import { z } from "zod";
import {
  apiV1Error,
  apiV1Json,
  authenticateApiV1Request,
  isValidUuid,
  parseApiV1JsonBody,
} from "@/lib/api/v1-auth";
import { createApiV1Caller, handleApiV1Error } from "@/lib/api/v1-caller";
import {
  blockTypeSchema,
  customStylesSchema,
  gateInputSchema,
} from "@/lib/schemas/bio";

const createBlockBodySchema = z.object({
  tabId: z.string().uuid().optional().nullable(),
  parentFolderId: z.string().uuid().optional().nullable(),
  type: blockTypeSchema,
  layout: z.string().min(1).max(40).default("button"),
  title: z.string().trim().max(160).default(""),
  url: z
    .string()
    .url()
    .refine((value) => value.startsWith("https://") || value.startsWith("http://"), {
      message: "URL must start with http:// or https://",
    })
    .optional()
    .nullable(),
  thumbnailUploadId: z.string().uuid().optional().nullable(),
  fileUploadId: z.string().uuid().optional().nullable(),
  data: z.unknown().default({ v: 1 }),
  customStyles: customStylesSchema.optional().nullable(),
  gateConfig: gateInputSchema.optional().nullable(),
  publishAt: z.string().datetime().optional().nullable(),
  unpublishAt: z.string().datetime().optional().nullable(),
  orderKey: z.string().min(1).max(64).optional(),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ profileId: string }> }
): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "blocks:read",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const { profileId } = await context.params;
  if (!isValidUuid(profileId)) {
    return apiV1Error(404, "not_found", "Profile not found.", undefined, ctx.rateLimitHeaders);
  }

  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const items = await caller.block.list({ profileId });
    return apiV1Json({ blocks: items }, 200, ctx.rateLimitHeaders);
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}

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
    createBlockBodySchema,
    ctx.rateLimitHeaders
  );
  if (!parsed.ok) return parsed.response;

  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const created = await caller.block.create({
      profileId,
      ...parsed.data,
    });
    return apiV1Json({ block: created }, 201, ctx.rateLimitHeaders);
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}
