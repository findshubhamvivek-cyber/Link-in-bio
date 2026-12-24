import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import {
  blocks,
  profiles,
  profileTabs,
  slugRedirects,
  uploads,
  workspaces,
} from "@/db/schema";
import { getAllowedFrameOrigins } from "@/lib/renderer/embeds";
import { renderPublicBioHtml, renderUnavailableHtml } from "@/lib/renderer/html";
import { getPixelCspOrigins } from "@/lib/renderer/pixels";
import { buildProfileViewModel } from "@/lib/renderer/view-model";
import {
  migrateBlockData,
  migrateTheme,
  migrateVcardConfig,
  sanitizeGateForClient,
} from "@/lib/schemas/bio";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";

function buildPublicCsp(options: {
  allowMediaFrames: boolean;
  pixelScriptOrigins?: string[];
  pixelConnectOrigins?: string[];
}): string {
  const frameSrc = options.allowMediaFrames
    ? `frame-src ${getAllowedFrameOrigins().join(" ")}`
    : "frame-src 'none'";
  const scriptSrc =
    options.pixelScriptOrigins && options.pixelScriptOrigins.length > 0
      ? `script-src 'unsafe-inline' ${options.pixelScriptOrigins.join(" ")}`
      : "script-src 'unsafe-inline'";
  const connectSrc =
    options.pixelConnectOrigins && options.pixelConnectOrigins.length > 0
      ? `connect-src 'self' ${options.pixelConnectOrigins.join(" ")}`
      : "connect-src 'self'";

  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    scriptSrc,
    "img-src https: http: data:",
    "font-src https: data:",
    connectSrc,
    frameSrc,
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function isRscRequest(request?: Request): boolean {
  if (!request) return false;
  if (request.headers.get("rsc") || request.headers.get("x-ll-rsc-bypass") === "1") {
    return true;
  }
  try {
    const url = new URL(request.url);
    return url.searchParams.has("_rsc");
  } catch {
    return false;
  }
}

function extractRequestedTabSlug(request?: Request): string | null {
  if (!request) return null;
  try {
    const url = new URL(request.url);
    const raw = url.searchParams.get("tab")?.trim().toLowerCase();
    return raw && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export async function renderBioResponseForSlug(
  rawSlug: string,
  options: { db?: Database; now?: Date; request?: Request; activeTabSlug?: string | null } = {}
): Promise<Response> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const slug = rawSlug.trim().toLowerCase();
  const rscBypass = isRscRequest(options.request);
  const requestedTabSlug = options.activeTabSlug ?? extractRequestedTabSlug(options.request);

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
    const tabSuffix = requestedTabSlug ? `/${encodeURIComponent(requestedTabSlug)}` : "";
    const targetUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(
      redirectRow.targetSlug
    )}${tabSuffix}`;
    return new Response(null, {
      status: 301,
      headers: {
        Location: targetUrl,
        "Cache-Control": rscBypass
          ? "private, no-store"
          : `public, s-maxage=${env.PUBLIC_CACHE_MAX_AGE_SECONDS}`,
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
        "Cache-Control": rscBypass
          ? "private, no-store"
          : `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
      },
    });
  }

  const { profile, workspace, avatar } = record;
  const cacheControl = rscBypass
    ? "private, no-store"
    : `public, s-maxage=${env.PUBLIC_CACHE_MAX_AGE_SECONDS}, stale-while-revalidate=${env.PUBLIC_CACHE_SWR_SECONDS}, stale-if-error=${env.PUBLIC_CACHE_SIE_SECONDS}`;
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
        "Content-Security-Policy": buildPublicCsp({ allowMediaFrames: false }),
      },
    });
  }

  // 2. Prospect workspace -> slug returns 404 until claimed
  if (workspace.subscriptionStatus === "PROSPECT") {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": rscBypass
          ? "private, no-store"
          : `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  }

  // 3 & 4. Single entitlement rule: Full vs Lite
  const mode = isWorkspaceFullAccess(workspace, now) ? "FULL" : "LITE";
  const allowDirectTabUrls = mode === "FULL" && workspace.plan === "PRO";

  const [profileBlocks, tabRows] = await Promise.all([
    db
      .select()
      .from(blocks)
      .where(
        and(
          eq(blocks.profileId, profile.id),
          eq(blocks.isHidden, false),
          isNull(blocks.deletedAt)
        )
      )
      .orderBy(asc(blocks.orderKey), asc(blocks.createdAt)),
    db
      .select()
      .from(profileTabs)
      .where(and(eq(profileTabs.profileId, profile.id), eq(profileTabs.isVisible, true)))
      .orderBy(asc(profileTabs.orderKey), asc(profileTabs.createdAt)),
  ]);

  // If a direct tab slug was requested via /<slug>/<tabSlug>, validate it cleanly
  if (requestedTabSlug) {
    const matchedTab = tabRows.find(
      (t) => t.slug.toLowerCase() === requestedTabSlug
    );
    if (!allowDirectTabUrls || !matchedTab) {
      return new Response("Not found", {
        status: 404,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": rscBypass
            ? "private, no-store"
            : `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
          "Cache-Tag": cacheTags,
        },
      });
    }
  }

  // Batch resolve block thumbnails and private file metadata in 1 query (no N+1)
  const uploadIds = Array.from(
    new Set(
      profileBlocks
        .flatMap((b) => [b.thumbnailUploadId, b.fileUploadId])
        .filter((id): id is string => Boolean(id))
    )
  );
  const thumbUrlById = new Map<string, string>();
  const fileMetaById = new Map<string, { filename: string; size: number; mime: string }>();
  if (uploadIds.length > 0) {
    const uploadRows = await db
      .select({
        id: uploads.id,
        publicUrl: uploads.publicUrl,
        variants: uploads.variants,
        isPrivate: uploads.isPrivate,
        originalFilename: uploads.originalFilename,
        size: uploads.size,
        mime: uploads.mime,
      })
      .from(uploads)
      .where(inArray(uploads.id, uploadIds));
    for (const row of uploadRows) {
      if (row.isPrivate) {
        fileMetaById.set(row.id, {
          filename: row.originalFilename ?? "download",
          size: row.size,
          mime: row.mime,
        });
      } else {
        thumbUrlById.set(
          row.id,
          row.variants?.md?.publicUrl ?? row.variants?.sm?.publicUrl ?? row.publicUrl
        );
      }
    }
  }

  const avatarUrl =
    avatar?.variants?.sm?.publicUrl ?? avatar?.publicUrl ?? null;
  const vcardConfig = migrateVcardConfig(profile.vcardConfig);

  const renderInput = {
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
      vcardEnabled: vcardConfig.enabled,
    },
    tabs: tabRows.map((t) => ({
      id: t.id,
      slug: t.slug,
      label: t.label,
      isDefault: t.isDefault,
      isVisible: t.isVisible,
    })),
    activeTabSlug: requestedTabSlug,
    allowDirectTabUrls,
    blocks: profileBlocks.map((b) => {
      const gate = sanitizeGateForClient(b.gateConfig);
      return {
        id: b.id,
        tabId: b.tabId,
        parentFolderId: b.parentFolderId,
        type: b.type,
        layout: b.layout,
        title: b.title,
        // Never emit gated destination URLs or private file IDs in cached edge HTML
        url: gate ? null : b.url,
        thumbnailUrl: b.thumbnailUploadId ? (thumbUrlById.get(b.thumbnailUploadId) ?? null) : null,
        fileUploadId: gate ? null : b.fileUploadId,
        fileMeta: b.fileUploadId ? (fileMetaById.get(b.fileUploadId) ?? null) : null,
        data: migrateBlockData(b.type, b.data),
        customStyles: b.customStyles,
        gate,
        publishAt: b.publishAt ? b.publishAt.toISOString() : null,
        unpublishAt: b.unpublishAt ? b.unpublishAt.toISOString() : null,
        isHidden: b.isHidden,
      };
    }),
    mode: mode as "FULL" | "LITE",
    appName: env.APP_NAME,
    publicBaseUrl: env.PUBLIC_URL,
    liteMaxLinks: env.LITE_MAX_LINKS,
    now,
  };

  const vm = buildProfileViewModel(renderInput);
  const html = renderPublicBioHtml({
    ...renderInput,
    seoTitle: profile.seo.title,
    seoDescription: profile.seo.description,
    isNoindex: profile.isNoindex,
    trackingPixels: profile.trackingPixels,
  });

  const pixelOrigins = getPixelCspOrigins(profile.trackingPixels, mode);

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": cacheControl,
    "Cache-Tag": cacheTags,
    "Content-Security-Policy": buildPublicCsp({
      allowMediaFrames: vm.hasMediaEmbeds,
      pixelScriptOrigins: pixelOrigins.scriptOrigins,
      pixelConnectOrigins: pixelOrigins.connectOrigins,
    }),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });

  if (rscBypass) {
    headers.set("X-RSC-Bypass", "1");
  }

  if (profile.isNoindex) {
    headers.set("X-Robots-Tag", "noindex, nofollow");
  }

  return new Response(html, { status: 200, headers });
}
