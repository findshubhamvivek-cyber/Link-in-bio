import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { DESIGN_TOKENS } from "@/config/design-tokens";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { blocks, profiles, profileTabs, prospectClaims, uploads } from "@/db/schema";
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

function buildPreviewCsp(allowMediaFrames: boolean): string {
  const frameSrc = allowMediaFrames
    ? `frame-src ${getAllowedFrameOrigins().join(" ")}`
    : "frame-src 'none'";

  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "script-src 'unsafe-inline'",
    "img-src https: http: data:",
    "font-src https: data:",
    "connect-src 'self'",
    frameSrc,
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

function injectPreviewBanner(html: string, appName: string): string {
  const banner = `<div style="position:sticky;top:0;z-index:20;background:${DESIGN_TOKENS.ink};color:${DESIGN_TOKENS.canvas};padding:10px 16px;text-align:center;font-family:${DESIGN_TOKENS.fontSans};font-size:13px;font-weight:600;border-bottom:1px solid rgba(255,255,255,0.12);">Private preview on ${appName} &middot; Not publicly listed or indexed until claimed</div>`;
  return html.replace("<body>", `<body>${banner}`);
}

export async function renderProspectPreviewResponse(
  rawPreviewToken: string,
  options: { db?: Database; now?: Date } = {}
): Promise<Response> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const tokenHash = hashOpaqueToken(rawPreviewToken);

  const [record] = await db
    .select({
      claim: prospectClaims,
      profile: profiles,
      avatar: uploads,
    })
    .from(prospectClaims)
    .innerJoin(profiles, eq(profiles.id, prospectClaims.profileId))
    .leftJoin(uploads, eq(uploads.id, profiles.avatarUploadId))
    .where(
      and(
        eq(prospectClaims.previewTokenHash, tokenHash),
        inArray(prospectClaims.status, ["CREATED", "PREVIEW_VIEWED"]),
        gt(prospectClaims.expiresAt, now)
      )
    )
    .limit(1);

  if (!record || record.profile.isSuspended) {
    return new Response(renderUnavailableHtml(env.APP_NAME), {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
        "Content-Security-Policy": buildPreviewCsp(false),
      },
    });
  }

  // Record preview view and promote CREATED -> PREVIEW_VIEWED for §3.7 funnel
  await db
    .update(prospectClaims)
    .set({
      previewViews: sql`${prospectClaims.previewViews} + 1`,
      status: record.claim.status === "CREATED" ? "PREVIEW_VIEWED" : record.claim.status,
      updatedAt: now,
    })
    .where(eq(prospectClaims.id, record.claim.id));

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
      .where(
        and(eq(profileTabs.profileId, record.profile.id), eq(profileTabs.isVisible, true))
      )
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
      .select({ id: uploads.id, publicUrl: uploads.publicUrl, variants: uploads.variants })
      .from(uploads)
      .where(inArray(uploads.id, thumbIds));
    for (const row of thumbRows) {
      thumbUrlById.set(
        row.id,
        row.variants?.md?.publicUrl ?? row.variants?.sm?.publicUrl ?? row.publicUrl
      );
    }
  }

  const avatarUrl =
    record.avatar?.variants?.sm?.publicUrl ?? record.avatar?.publicUrl ?? null;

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
    isNoindex: true,
    disableBeacon: true,
  });

  return new Response(injectPreviewBanner(baseHtml, env.APP_NAME), {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Security-Policy": buildPreviewCsp(vm.hasMediaEmbeds),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    },
  });
}
