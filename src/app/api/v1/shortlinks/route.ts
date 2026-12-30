import { z } from "zod";
import {
  apiV1Json,
  authenticateApiV1Request,
  parseApiV1JsonBody,
} from "@/lib/api/v1-auth";
import { createApiV1Caller, handleApiV1Error } from "@/lib/api/v1-caller";

const createShortlinkBodySchema = z.object({
  title: z.string().trim().max(120).default(""),
  destinationUrl: z
    .string()
    .trim()
    .url()
    .refine((value) => value.startsWith("https://") || value.startsWith("http://"), {
      message: "URL must start with https:// or http://",
    }),
  code: z.string().trim().max(64).optional(),
  domainId: z.string().uuid().optional().nullable(),
  profileId: z.string().uuid().optional().nullable(),
});

export async function GET(request: Request): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "shortlinks:read",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const result = await caller.shortlink.list();
    return apiV1Json(result, 200, ctx.rateLimitHeaders);
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}

export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "shortlinks:write",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const parsed = await parseApiV1JsonBody(
    request,
    createShortlinkBodySchema,
    ctx.rateLimitHeaders
  );
  if (!parsed.ok) return parsed.response;

  try {
    const caller = await createApiV1Caller(ctx, request.headers);
    const created = await caller.shortlink.create(parsed.data);
    return apiV1Json({ shortLink: created }, 201, ctx.rateLimitHeaders);
  } catch (error) {
    return handleApiV1Error(error, ctx.rateLimitHeaders);
  }
}
