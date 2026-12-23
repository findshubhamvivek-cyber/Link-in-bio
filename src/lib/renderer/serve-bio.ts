import { and, asc, eq, gt } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { blocks, profiles, slugRedirects, uploads, workspaces } from "@/db/schema";
import { renderPublicBioHtml, renderUnavailableHtml } from "@/lib/renderer/html";
import { migrateBlockData, migrateTheme } from "@/lib/schemas/bio";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";

const PUBLIC_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "img-src https: data:",
  "font-src https: data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

export async function renderBioResponseForSlug(
  rawSlug: string,
  options: { db?: Database; now?: Date } = {}
): Promise<Response> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const slug = rawSlug.trim().toLowerCase();

  // 1. Check active slug redirects first
  const [redirectRow] = await db
    .select({
      targetSlug: profiles.slug,
    })
    .from(slugRedirects)
    .innerJoin(profiles, eq(profiles.id, slugRedirects.profileId))
    .where(and(eq(slugRedirects.oldSlug, slug), gt(slugRedirects.expiresAt, now)))
    .limit(1);

  if (redirectRow && redirectRow.targetSlug.toLowerCase() !== slug) {
    const targetUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(
      redirectRow.targetSlug
    )}`;
    return new Response(null, {
      status: 301,
      headers: {
        Location: targetUrl,
        "Cache-Control": `public, s-maxage=${env.PUBLIC_CACHE_MAX_AGE_SECONDS}`,
      },
    });
  }

  // 2. Load profile + workspace
  const [record] = await db
    .select({
      profile: profiles,
      workspace: workspaces,
      avatar: uploads,
    })
    .from(profiles)
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .leftJoin(uploads, eq(uploads.id, profiles.avatarUploadId))
    .where(eq(profiles.slug, slug))
    .limit(1);

  if (!record) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
      },
    });
  }

  const { profile, workspace, avatar } = record;
  const cacheControl = `public, s-maxage=${env.PUBLIC_CACHE_MAX_AGE_SECONDS}, stale-while-revalidate=${env.PUBLIC_CACHE_SWR_SECONDS}, stale-if-error=${env.PUBLIC_CACHE_SIE_SECONDS}`;
  const cacheTags = `p-${profile.id}, s-${profile.slug.toLowerCase()}`;

  // Access gate order per Plan v3 §5.1:
  // 1. Suspended -> neutral unavailable page
  if (profile.isSuspended) {
    return new Response(renderUnavailableHtml(env.APP_NAME), {
      status: 451,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": cacheControl,
        "Cache-Tag": cacheTags,
        "X-Robots-Tag": "noindex, nofollow",
        "Content-Security-Policy": PUBLIC_CSP,
      },
    });
  }

  // 2. Prospect workspace -> slug returns 404 until claimed
  if (workspace.subscriptionStatus === "PROSPECT") {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  }

  // 3 & 4. Single entitlement rule: Full vs Lite
  const mode = isWorkspaceFullAccess(workspace, now) ? "FULL" : "LITE";

  const profileBlocks = await db
    .select()
    .from(blocks)
    .where(and(eq(blocks.profileId, profile.id), eq(blocks.isHidden, false)))
    .orderBy(asc(blocks.orderKey), asc(blocks.createdAt));

  const avatarUrl =
    avatar?.variants?.sm?.publicUrl ?? avatar?.publicUrl ?? null;

  const html = renderPublicBioHtml({
    profile: {
      id: profile.id,
      slug: profile.slug,
      displayName: profile.displayName,
      bio: profile.bio,
      avatarUrl,
      theme: migrateTheme(profile.theme),
      liteLinkIds: profile.liteLinkIds,
      showShareButton: profile.settings.showShareButton,
      showReportLink: profile.settings.showReportLink,
    },
    blocks: profileBlocks.map((b) => ({
      id: b.id,
      type: b.type,
      layout: b.layout,
      title: b.title,
      url: b.url,
      data: migrateBlockData(b.type, b.data),
      customStyles: b.customStyles,
      isHidden: b.isHidden,
    })),
    mode,
    appName: env.APP_NAME,
    publicBaseUrl: env.PUBLIC_URL,
    liteMaxLinks: env.LITE_MAX_LINKS,
    seoTitle: profile.seo.title,
    seoDescription: profile.seo.description,
    isNoindex: profile.isNoindex,
  });

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": cacheControl,
    "Cache-Tag": cacheTags,
    "Content-Security-Policy": PUBLIC_CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });

  if (profile.isNoindex) {
    headers.set("X-Robots-Tag", "noindex, nofollow");
  }

  return new Response(html, { status: 200, headers });
}
