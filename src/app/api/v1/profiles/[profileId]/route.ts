import { z } from "zod";
import { getEnv } from "@/config/env";
import {
  apiV1Error,
  apiV1Json,
  authenticateApiV1Request,
  isValidUuid,
  parseApiV1JsonBody,
} from "@/lib/api/v1-auth";
import { createApiV1Caller, handleApiV1Error } from "@/lib/api/v1-caller";
import {
  profileSettingsSchema,
  seoConfigSchema,
  themeSchemaV1,
  trackingPixelsSchema,
  vcardConfigSchema,
} from "@/lib/schemas/bio";

const updateProfileBodySchema = z.object({
  slug: z.string().min(2).max(80).optional(),
  displayName: z.string().trim().min(1).max(80).optional(),
  bio: z.string().trim().max(300).optional(),
  avatarUploadId: z.string().uuid().nullable().optional(),
  theme: themeSchemaV1.optional(),
  seo: seoConfigSchema.optional(),
  settings: profileSettingsSchema.optional(),
  vcardConfig: vcardConfigSchema.optional(),
  trackingPixels: trackingPixelsSchema.optional(),
  liteLinkIds: z.array(z.string().uuid()).max(20).optional(),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ profileId: string }> }
): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "profiles:read",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const { profileId } = await context.params;
  if (!isValidUuid(profileId)) {
    return apiV1Error(404, "not_found", "Profile not found.", undefined, ctx.rateLimitHeaders);
  }

  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const detail = await caller.profile.byId({ profileId });
    const publicBase = getEnv().PUBLIC_URL.replace(/\/$/, "");
    return apiV1Json(
      {
        profile: {
          ...detail,
          publicUrl: `${publicBase}/${encodeURIComponent(detail.slug)}`,
        },
      },
      200,
      ctx.rateLimitHeaders
    );
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ profileId: string }> }
): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "profiles:write",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const { profileId } = await context.params;
  if (!isValidUuid(profileId)) {
    return apiV1Error(404, "not_found", "Profile not found.", undefined, ctx.rateLimitHeaders);
  }

  const parsed = await parseApiV1JsonBody(
    request,
    updateProfileBodySchema,
    ctx.rateLimitHeaders
  );
  if (!parsed.ok) return parsed.response;

  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const updated = await caller.profile.update({
      profileId,
      ...parsed.data,
    });
    const publicBase = getEnv().PUBLIC_URL.replace(/\/$/, "");
    return apiV1Json(
      {
        profile: {
          ...updated,
          publicUrl: `${publicBase}/${encodeURIComponent(updated.slug)}`,
        },
      },
      200,
      ctx.rateLimitHeaders
    );
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ profileId: string }> }
): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "profiles:write",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const { profileId } = await context.params;
  if (!isValidUuid(profileId)) {
    return apiV1Error(404, "not_found", "Profile not found.", undefined, ctx.rateLimitHeaders);
  }

  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const result = await caller.profile.delete({ profileId });
    return apiV1Json(result, 200, ctx.rateLimitHeaders);
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}
