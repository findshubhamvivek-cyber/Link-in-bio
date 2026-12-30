import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { DESIGN_TOKENS } from "@/config/design-tokens";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { blocks, profiles, profileTabs, prospectClaims, uploads } from "@/db/schema";
import { isBotUserAgent } from "@/lib/analytics/beacon";
import { hashOpaqueToken } from "@/lib/growth/prospect-pool";
import { getAllowedFrameOrigins } from "@/lib/renderer/embeds";
import { renderPublicBioHtml, renderUnavailableHtml } from "@/lib/renderer/html";
import { buildProfileViewModel } from "@/lib/renderer/view-model";
import {
  migrateBlockData,
  migrateTheme,
  migrateVcardConfig,
  sanitizeGateForClient,
} from "@/lib/schemas/bio";

function buildPreviewCsp(options: {
  allowMediaFrames: boolean;
  allowHttpImages: boolean;
}): string {
  const frameSrc = options.allowMediaFrames
    ? `frame-src ${getAllowedFrameOrigins().join(" ")}`
    : "frame-src 'none'";
  const imgSrc = options.allowHttpImages
    ? "img-src https: http: data:"
    : "img-src https: data:";

  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "script-src 'unsafe-inline'",
    imgSrc,
    "font-src https: data:",
    "connect-src 'self'",
    frameSrc,
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function injectPreviewBanner(html: string, appName: string): string {
  const banner = `<div style="position:sticky;top:0;z-index:20;background:${DESIGN_TOKENS.ink};color:${DESIGN_TOKENS.canvas};padding:10px 16px;text-align:center;font-family:${DESIGN_TOKENS.fontSans};font-size:13px;font-weight:600;border-bottom:1px solid rgba(255,255,255,0.12);">Private preview on ${escapeHtml(appName)} &middot; Not publicly listed or indexed until claimed</div>`;
  return html.replace(/<body([^>]*)>/i, `<body$1>${banner}`);
}

function isAdminPreviewRequest(request?: Request): boolean {
  if (!request) return false;
  try {
    return new URL(request.url).searchParams.get("adminPreview") === "1";
  } catch {
    return false;
  }
}

export async function renderProspectPreviewResponse(
  rawPreviewToken: string,
  options: { db?: Database; now?: Date; request?: Request } = {}
): Promise<Response> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const tokenHash = hashOpaqueToken(rawPreviewToken);
  const allowHttpImages =
    env.PUBLIC_URL.startsWith("http://") ||
    Boolean(env.S3_PUBLIC_BASE_URL?.startsWith("http://"));

  const [record] = await db
    .select({
      claim: prospectClaims,
      profile: profiles,
      avatar: uploads,
    })
    .from(prospectClaims)
    .leftJoin(profiles, eq(profiles.id, prospectClaims.profileId))
    .leftJoin(uploads, eq(uploads.id, profiles.avatarUploadId))
    .where(eq(prospectClaims.previewTokenHash, tokenHash))
    .limit(1);

  if (!record || !record.profile || record.profile.isSuspended) {
    return new Response(renderUnavailableHtml(env.APP_NAME), {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": buildPreviewCsp({
          allowMediaFrames: false,
          allowHttpImages,
        }),
      },
    });
  }

  // Once claimed, forward any lingering preview link cleanly to the live public page
  if (record.claim.status === "CLAIMED") {
    const liveUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(record.profile.slug)}`;
    return new Response(null, {
      status: 302,
      headers: {
        Location: liveUrl,
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
        "Referrer-Policy": "no-referrer",
      },
    });
  }

  if (
    (record.claim.status !== "CREATED" && record.claim.status !== "PREVIEW_VIEWED") ||
    record.claim.expiresAt <= now
  ) {
    return new Response(renderUnavailableHtml(env.APP_NAME), {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": buildPreviewCsp({
          allowMediaFrames: false,
          allowHttpImages,
        }),
      },
    });
  }

  // Record human prospect preview views (exclude link-preview bots & admin QA clicks)
  const userAgent = options.request?.headers.get("user-agent")?.trim() ?? "";
  const isKnownBot = userAgent.length > 0 && isBotUserAgent(userAgent);
  const shouldCountView = !isAdminPreviewRequest(options.request) && !isKnownBot;
  if (shouldCountView) {
    await db
      .update(prospectClaims)
      .set({
        previewViews: sql`${prospectClaims.previewViews} + 1`,
        status: record.claim.status === "CREATED" ? "PREVIEW_VIEWED" : record.claim.status,
        updatedAt: now,
      })
      .where(eq(prospectClaims.id, record.claim.id));
  }

  const [profileBlocks, tabRows] = await Promise.all([
    db
      .select()
      .from(blocks)
      .where(
        and(
          eq(blocks.profileId, record.profile.id),
          eq(blocks.isHidden, false),
          isNull(blocks.deletedAt)
        )
      )
      .orderBy(asc(blocks.orderKey), asc(blocks.createdAt)),
    db
      .select()
      .from(profileTabs)
      .where(eq(profileTabs.profileId, record.profile.id))
      .orderBy(asc(profileTabs.orderKey), asc(profileTabs.createdAt)),
  ]);

  const thumbIds = Array.from(
    new Set(
      profileBlocks
        .map((b) => b.thumbnailUploadId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const thumbUrlById = new Map<string, string>();
  if (thumbIds.length > 0) {
    const thumbRows = await db
      .select({
        id: uploads.id,
        publicUrl: uploads.publicUrl,
        variants: uploads.variants,
        status: uploads.status,
      })
      .from(uploads)
      .where(inArray(uploads.id, thumbIds));
    for (const row of thumbRows) {
      if (row.status === "FAILED") continue;
      thumbUrlById.set(
        row.id,
        row.variants?.md?.publicUrl ?? row.variants?.sm?.publicUrl ?? row.publicUrl
      );
    }
  }

  const avatarUrl =
    record.avatar && record.avatar.status !== "FAILED"
      ? (record.avatar.variants?.sm?.publicUrl ?? record.avatar.publicUrl ?? null)
      : null;

  const renderInput = {
    profile: {
      id: record.profile.id,
      slug: record.profile.slug,
      displayName: record.profile.displayName,
      bio: record.profile.bio,
      avatarUrl,
      theme: migrateTheme(record.profile.theme),
      liteLinkIds: record.profile.liteLinkIds,
      showShareButton: false,
      showReportLink: true,
      vcardEnabled: migrateVcardConfig(record.profile.vcardConfig).enabled,
    },
    tabs: tabRows.map((t) => ({
      id: t.id,
      slug: t.slug,
      label: t.label,
      isDefault: t.isDefault,
      isVisible: t.isVisible,
    })),
    blocks: profileBlocks.map((b) => {
      const gate = sanitizeGateForClient(b.gateConfig);
      return {
        id: b.id,
        tabId: b.tabId,
        parentFolderId: b.parentFolderId,
        type: b.type,
        layout: b.layout,
        title: b.title,
        url: gate ? null : b.url,
        thumbnailUrl: b.thumbnailUploadId ? (thumbUrlById.get(b.thumbnailUploadId) ?? null) : null,
        fileUploadId: gate ? null : b.fileUploadId,
        data: migrateBlockData(b.type, b.data),
        customStyles: b.customStyles,
        gate,
        publishAt: b.publishAt ? b.publishAt.toISOString() : null,
        unpublishAt: b.unpublishAt ? b.unpublishAt.toISOString() : null,
        isHidden: b.isHidden,
      };
    }),
    mode: "FULL" as const,
    appName: env.APP_NAME,
    publicBaseUrl: env.PUBLIC_URL,
    liteMaxLinks: env.LITE_MAX_LINKS,
    now,
  };

  const vm = buildProfileViewModel(renderInput);
  const baseHtml = renderPublicBioHtml({
    ...renderInput,
    seoTitle: `${record.profile.displayName} (Preview) | ${env.APP_NAME}`,
    seoDescription: record.profile.bio,
    seoOgImageUrl: record.profile.seo.ogImageUrl,
    isNoindex: true,
    disableBeacon: true,
  });

  return new Response(injectPreviewBanner(baseHtml, env.APP_NAME), {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Security-Policy": buildPreviewCsp({
        allowMediaFrames: vm.hasMediaEmbeds,
        allowHttpImages,
      }),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}
