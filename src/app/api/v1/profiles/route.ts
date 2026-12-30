import { z } from "zod";
import { getEnv } from "@/config/env";
import {
  apiV1Json,
  authenticateApiV1Request,
  parseApiV1JsonBody,
} from "@/lib/api/v1-auth";
import { createApiV1Caller, handleApiV1Error } from "@/lib/api/v1-caller";

const createProfileBodySchema = z.object({
  slug: z.string().min(2).max(80),
  displayName: z.string().trim().min(1).max(80),
  bio: z.string().trim().max(300).default(""),
});

export async function GET(request: Request): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "profiles:read",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const items = await caller.profile.list();
    const publicBase = getEnv().PUBLIC_URL.replace(/\/$/, "");
    return apiV1Json(
      {
        profiles: items.map((p) => ({
          id: p.id,
          slug: p.slug,
          displayName: p.displayName,
          bio: p.bio,
          avatarUrl: p.avatarUrl,
          publicUrl: `${publicBase}/${encodeURIComponent(p.slug)}`,
          isNoindex: p.isNoindex,
          isSuspended: p.isSuspended,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
        })),
      },
      200,
      ctx.rateLimitHeaders
    );
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}

export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "profiles:write",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const parsed = await parseApiV1JsonBody(
    request,
    createProfileBodySchema,
    ctx.rateLimitHeaders
  );
  if (!parsed.ok) return parsed.response;

  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const created = await caller.profile.create(parsed.data);
    const publicBase = getEnv().PUBLIC_URL.replace(/\/$/, "");
    return apiV1Json(
      {
        profile: {
          ...created,
          publicUrl: `${publicBase}/${encodeURIComponent(created.slug)}`,
        },
      },
      201,
      ctx.rateLimitHeaders
    );
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}
