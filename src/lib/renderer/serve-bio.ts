import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import { clientEnv } from "@/config/client-env";
import { getEnv } from "@/config/env";
import { getReadDb, type Database } from "@/db";
import {
  blocks,
  profiles,
  profileTabs,
  slugRedirects,
  uploads,
  users,
  workspaces,
} from "@/db/schema";
import { getAllowedFrameOrigins } from "@/lib/renderer/embeds";
import { renderPublicBioHtml, renderUnavailableHtml } from "@/lib/renderer/html";
import { getPixelCspOrigins } from "@/lib/renderer/pixels";
import { buildProfileViewModel } from "@/lib/renderer/view-model";
import {
  migrateBlockData,
  migrateProfileSettings,
  migrateTheme,
  migrateVcardConfig,
  sanitizeGateForClient,
} from "@/lib/schemas/bio";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";

function buildPublicCsp(options: {
  allowMediaFrames: boolean;
  allowHttpImages: boolean;
  allowSelfScripts?: boolean;
  turnstileOrigin?: string | null;
  pixelScriptOrigins?: string[];
  pixelConnectOrigins?: string[];
}): string {
  const frameOrigins: string[] = [];
  if (options.allowMediaFrames) {
    frameOrigins.push(...getAllowedFrameOrigins());
  }
  if (options.turnstileOrigin) {
    frameOrigins.push(options.turnstileOrigin);
  }
  const frameSrc =
    frameOrigins.length > 0
      ? `frame-src ${Array.from(new Set(frameOrigins)).join(" ")}`
      : "frame-src 'none'";

  const scriptOrigins = [
    ...(options.allowSelfScripts ? ["'self'"] : []),
    ...(options.pixelScriptOrigins ?? []),
    ...(options.turnstileOrigin ? [options.turnstileOrigin] : []),
  ];
  const scriptSrc =
    scriptOrigins.length > 0
      ? `script-src 'unsafe-inline' ${Array.from(new Set(scriptOrigins)).join(" ")}`
      : "script-src 'unsafe-inline'";

  const connectOrigins = [
    ...(options.pixelConnectOrigins ?? []),
    ...(options.turnstileOrigin ? [options.turnstileOrigin] : []),
  ];
  const connectSrc =
    connectOrigins.length > 0
      ? `connect-src 'self' ${Array.from(new Set(connectOrigins)).join(" ")}`
      : "connect-src 'self'";
  const imgSrc = options.allowHttpImages
    ? "img-src https: http: data:"
    : "img-src https: data:";

  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    scriptSrc,
    imgSrc,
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
  options: {
    db?: Database;
    now?: Date;
    request?: Request;
    activeTabSlug?: string | null;
    isCustomDomain?: boolean;
    servingHost?: string;
  } = {}
): Promise<Response> {
  const env = getEnv();
  const db = options.db ?? getReadDb();
  const now = options.now ?? new Date();
  const slug = rawSlug.trim().toLowerCase();
  const rscBypass = isRscRequest(options.request);
  const requestedTabSlug = options.activeTabSlug ?? extractRequestedTabSlug(options.request);
  const allowHttpImages =
    env.PUBLIC_URL.startsWith("http://") ||
    Boolean(env.S3_PUBLIC_BASE_URL?.startsWith("http://"));

  // 1. Check active slug redirects first (only on standard platform host, not pinned custom domain)
  if (!options.isCustomDomain) {
    const [redirectRow] = await db
      .select({
        profileId: profiles.id,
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
          "Cache-Tag": `p-${redirectRow.profileId}, s-${slug}`,
        },
      });
    }
  }

  // 2. Load profile + workspace + owner deletion state
  const [record] = await db
    .select({
      profile: profiles,
      workspace: workspaces,
      avatar: uploads,
      ownerDeletedAt: users.deletedAt,
    })
    .from(profiles)
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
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
        "Cache-Tag": `s-${slug}`,
      },
    });
  }

  const { profile, workspace, avatar, ownerDeletedAt } = record;
  const cacheControl = rscBypass
    ? "private, no-store"
    : `public, s-maxage=${env.PUBLIC_CACHE_MAX_AGE_SECONDS}, stale-while-revalidate=${env.PUBLIC_CACHE_SWR_SECONDS}, stale-if-error=${env.PUBLIC_CACHE_SIE_SECONDS}`;
  const cacheTags = `p-${profile.id}, s-${profile.slug.toLowerCase()}`;

  // Access gate order per Plan v3 §5.1:
  // 1. Suspended or soft-deleted owner -> neutral unavailable page
  if (profile.isSuspended || ownerDeletedAt !== null) {
    return new Response(renderUnavailableHtml(env.APP_NAME), {
      status: 451,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": cacheControl,
        "Cache-Tag": cacheTags,
        "X-Robots-Tag": "noindex, nofollow",
        "Content-Security-Policy": buildPublicCsp({
          allowMediaFrames: false,
          allowHttpImages,
        }),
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
        "Cache-Tag": cacheTags,
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  }

  // 3 & 4. Single entitlement rule: Full vs Lite
  const mode = isWorkspaceFullAccess(workspace, now) ? "FULL" : "LITE";
  const allowDirectTabUrls = mode === "FULL" && workspace.plan === "PRO";

  // Load ALL tabs (both visible and hidden) so view-model can drop blocks assigned to hidden tabs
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
      .where(eq(profileTabs.profileId, profile.id))
      .orderBy(asc(profileTabs.orderKey), asc(profileTabs.createdAt)),
  ]);

  // If a direct tab slug was requested via /<slug>/<tabSlug> (or /<tabSlug> on custom host), require Pro + visible tab
  if (requestedTabSlug) {
    const matchedTab = tabRows.find(
      (t) => t.isVisible && t.slug.toLowerCase() === requestedTabSlug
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
        status: uploads.status,
      })
      .from(uploads)
      .where(inArray(uploads.id, uploadIds));
    for (const row of uploadRows) {
      if (row.status === "FAILED") {
        continue;
      }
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
    avatar && avatar.status !== "FAILED"
      ? (avatar.variants?.sm?.publicUrl ?? avatar.publicUrl ?? null)
      : null;
  const vcardConfig = migrateVcardConfig(profile.vcardConfig);
  const profileSettings = migrateProfileSettings(profile.settings);
  const effectivePixels =
    workspace.plan === "PRO" ? profile.trackingPixels : undefined;

  const renderInput = {
    profile: {
      id: profile.id,
      slug: profile.slug,
      displayName: profile.displayName,
      bio: profile.bio,
      avatarUrl,
      theme: migrateTheme(profile.theme),
      liteLinkIds: profile.liteLinkIds,
      showShareButton: profileSettings.showShareButton,
      showReportLink: true,
      vcardEnabled: vcardConfig.enabled,
      wordmarkSvg: profileSettings.wordmarkEnabled ? (profileSettings.wordmarkSvg ?? null) : null,
      aiChat: profileSettings.aiChat
        ? {
            enabled: profileSettings.aiChat.enabled,
            greeting: profileSettings.aiChat.greeting,
            suggestedPrompts: profileSettings.aiChat.suggestedPrompts,
          }
        : null,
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
    isCustomDomain: Boolean(options.isCustomDomain),
    servingHost: options.servingHost,
    blocks: profileBlocks.map((b) => {
      const gate = sanitizeGateForClient(b.gateConfig);
      return {
        id: b.id,
        tabId: b.tabId,
        parentFolderId: b.parentFolderId,
        type: b.type,
        layout: b.layout,
        title: b.title,
        // Never emit gated destination URLs, private file IDs, or private file metadata in cached edge HTML
        url: gate ? null : b.url,
        thumbnailUrl: b.thumbnailUploadId ? (thumbUrlById.get(b.thumbnailUploadId) ?? null) : null,
        fileUploadId: gate ? null : b.fileUploadId,
        fileMeta: !gate && b.fileUploadId ? (fileMetaById.get(b.fileUploadId) ?? null) : null,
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
  const turnstileSiteKey = clientEnv.turnstileSiteKey;
  const needsTurnstile = vm.hasForm || vm.hasAiChat;
  let turnstileOrigin: string | null = null;
  if (needsTurnstile && turnstileSiteKey) {
    try {
      turnstileOrigin = new URL(env.TURNSTILE_SCRIPT_URL).origin;
    } catch {
      turnstileOrigin = null;
    }
  }

  const html = renderPublicBioHtml({
    ...renderInput,
    seoTitle: profile.seo.title,
    seoDescription: profile.seo.description,
    seoOgImageUrl: profile.seo.ogImageUrl,
    isNoindex: profile.isNoindex,
    trackingPixels: effectivePixels,
    turnstileSiteKey: needsTurnstile ? turnstileSiteKey : "",
    turnstileScriptUrl: needsTurnstile ? env.TURNSTILE_SCRIPT_URL : "",
    aiChatMaxPromptChars: env.AI_MAX_PROMPT_CHARS,
    aiChatMaxHistoryTurns: env.AI_CHAT_MAX_HISTORY_TURNS,
  });

  const pixelOrigins = getPixelCspOrigins(effectivePixels, mode);

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": cacheControl,
    "Cache-Tag": cacheTags,
    "Content-Security-Policy": buildPublicCsp({
      allowMediaFrames: vm.hasMediaEmbeds,
      allowHttpImages,
      allowSelfScripts: vm.hasAiChat,
      turnstileOrigin,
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
