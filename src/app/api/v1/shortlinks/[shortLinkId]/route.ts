import { z } from "zod";
import {
  apiV1Error,
  apiV1Json,
  authenticateApiV1Request,
  isValidUuid,
  parseApiV1JsonBody,
} from "@/lib/api/v1-auth";
import { createApiV1Caller, handleApiV1Error } from "@/lib/api/v1-caller";

const updateShortlinkBodySchema = z.object({
  title: z.string().trim().max(120).optional(),
  destinationUrl: z
    .string()
    .trim()
    .url()
    .refine((value) => value.startsWith("https://") || value.startsWith("http://"), {
      message: "URL must start with https:// or http://",
    })
    .optional(),
  isActive: z.boolean().optional(),
  profileId: z.string().uuid().optional().nullable(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ shortLinkId: string }> }
): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "shortlinks:write",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const { shortLinkId } = await context.params;
  if (!isValidUuid(shortLinkId)) {
    return apiV1Error(404, "not_found", "Shortlink not found.", undefined, ctx.rateLimitHeaders);
  }

  const parsed = await parseApiV1JsonBody(
    request,
    updateShortlinkBodySchema,
    ctx.rateLimitHeaders
  );
  if (!parsed.ok) return parsed.response;

  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const updated = await caller.shortlink.update({
      shortLinkId,
      ...parsed.data,
    });
    return apiV1Json({ shortLink: updated }, 200, ctx.rateLimitHeaders);
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ shortLinkId: string }> }
): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "shortlinks:write",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const { shortLinkId } = await context.params;
  if (!isValidUuid(shortLinkId)) {
    return apiV1Error(404, "not_found", "Shortlink not found.", undefined, ctx.rateLimitHeaders);
  }

  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const result = await caller.shortlink.delete({ shortLinkId });
    return apiV1Json(result, 200, ctx.rateLimitHeaders);
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}
