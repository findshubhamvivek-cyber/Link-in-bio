import { eq } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { profiles, users, workspaces } from "@/db/schema";
import { buildVcardContent } from "@/lib/renderer/vcard";
import { migrateVcardConfig } from "@/lib/schemas/bio";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";

export async function renderVcardResponseForSlug(
  rawSlug: string,
  options: { db?: Database; now?: Date } = {}
): Promise<Response> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const slug = rawSlug.trim().toLowerCase();

  const [record] = await db
    .select({
      profile: profiles,
      workspace: workspaces,
      ownerDeletedAt: users.deletedAt,
    })
    .from(profiles)
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(eq(profiles.slug, slug))
    .limit(1);

  const notFoundCacheTag = record
    ? `p-${record.profile.id}, s-${record.profile.slug.toLowerCase()}`
    : `s-${slug}`;

  if (
    !record ||
    record.ownerDeletedAt !== null ||
    record.profile.isSuspended ||
    record.workspace.subscriptionStatus === "PROSPECT" ||
    !isWorkspaceFullAccess(record.workspace, now)
  ) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
        "Cache-Tag": notFoundCacheTag,
      },
    });
  }

  const vcardConfig = migrateVcardConfig(record.profile.vcardConfig);
  if (!vcardConfig.enabled) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
        "Cache-Tag": notFoundCacheTag,
      },
    });
  }

  const profileUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(
    record.profile.slug
  )}`;
  const body = buildVcardContent({
    slug: record.profile.slug,
    displayName: record.profile.displayName,
    bio: record.profile.bio,
    profileUrl,
    config: vcardConfig,
  });

  const safeSlug = record.profile.slug.replace(/[^a-zA-Z0-9_-]/g, "_");
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/vcard; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeSlug}.vcf"`,
      "Cache-Control": `public, s-maxage=${env.PUBLIC_CACHE_MAX_AGE_SECONDS}, stale-while-revalidate=${env.PUBLIC_CACHE_SWR_SECONDS}`,
      "Cache-Tag": notFoundCacheTag,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  return renderVcardResponseForSlug(slug);
}
