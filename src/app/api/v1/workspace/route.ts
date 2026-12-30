import { count, eq } from "drizzle-orm";
import { profiles } from "@/db/schema";
import { apiV1Json, authenticateApiV1Request } from "@/lib/api/v1-auth";

export async function GET(request: Request): Promise<Response> {
  const auth = await authenticateApiV1Request(request, {
    requiredScope: "workspace:read",
  });
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  const [profileCountRow] = await ctx.db
    .select({ total: count() })
    .from(profiles)
    .where(eq(profiles.workspaceId, ctx.workspace.id));

  return apiV1Json(
    {
      workspace: {
        id: ctx.workspace.id,
        name: ctx.workspace.name,
        plan: ctx.workspace.plan,
        subscriptionStatus: ctx.workspace.subscriptionStatus,
        isFullAccess: !ctx.isLiteMode,
        isLiteMode: ctx.isLiteMode,
        profileLimit: ctx.workspace.profileLimit,
        profileCount: Number(profileCountRow?.total ?? 0),
        accessExpiresAt: ctx.workspace.accessExpiresAt.toISOString(),
        createdAt: ctx.workspace.createdAt.toISOString(),
      },
      apiKey: {
        id: ctx.apiKey.id,
        name: ctx.apiKey.name,
        keyPrefix: ctx.apiKey.keyPrefix,
        scopes: ctx.apiKey.scopes,
      },
    },
    200,
    ctx.rateLimitHeaders
  );
}
