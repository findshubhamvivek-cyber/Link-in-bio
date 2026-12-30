import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type Redis from "ioredis";
import QRCode from "qrcode";
import sharp from "sharp";
import { DESIGN_TOKENS } from "@/config/design-tokens";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import {
  blocks,
  customDomains,
  profiles,
  qrCodes,
  shortLinks,
  uploads,
  users,
  workspaces,
} from "@/db/schema";
import {
  enqueueServerAnalyticsEvent,
  shouldCountServerRedirectHit,
} from "@/lib/analytics/beacon";
import { isBlockContainerPubliclyVisible } from "@/lib/blocks/public-access";
import { logger } from "@/lib/logger";
import { renderUnavailableHtml } from "@/lib/renderer/html";
import {
  getQrStyleCatalog,
  migrateQrDesign,
  type QrDesignConfig,
} from "@/lib/schemas/growth-tools";
import { buildShortLinkPublicUrl } from "@/lib/shortlinks/service";
import {
  createR2StorageAdapter,
  isStorageConfigured,
  type ObjectStorageAdapter,
} from "@/lib/storage/s3";
import { isUnsafeVerdict } from "@/lib/trust/web-risk";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function channelToLinear(channel8Bit: number): number {
  const s = channel8Bit / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function hexToRelativeLuminance(hex: string): number {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return 0;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return (
    0.2126 * channelToLinear(r) +
    0.7152 * channelToLinear(g) +
    0.0722 * channelToLinear(b)
  );
}

/**
 * Computes WCAG 2.1 contrast ratio (1.0 to 21.0) between two hex colors.
 */
export function computeHexContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = hexToRelativeLuminance(fgHex);
  const l2 = hexToRelativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

export interface QrContrastEvaluation {
  ratio: number;
  minRequired: number;
  scannable: boolean;
  warning: string | null;
}

export function evaluateQrContrast(
  design: Pick<QrDesignConfig, "fgColor" | "fgGradientEnd" | "bgColor">,
  minRatio?: number
): QrContrastEvaluation {
  const threshold = minRatio ?? getEnv().QR_MIN_CONTRAST_RATIO;
  const primaryRatio = computeHexContrastRatio(design.fgColor, design.bgColor);
  const gradientRatio = design.fgGradientEnd
    ? computeHexContrastRatio(design.fgGradientEnd, design.bgColor)
    : primaryRatio;
  const worstRatio = Math.min(primaryRatio, gradientRatio);
  const scannable = worstRatio >= threshold;

  return {
    ratio: worstRatio,
    minRequired: threshold,
    scannable,
    warning: scannable
      ? null
      : `Low contrast (${worstRatio.toFixed(1)}:1). Aim for at least ${threshold.toFixed(1)}:1 so phone cameras scan reliably.`,
  };
}

/**
 * Loads a workspace-owned public logo upload from R2, enforces `QR_LOGO_MAX_BYTES` and
 * `UPLOAD_MAX_INPUT_PIXELS`, resizes to a clean 160x160 PNG, and returns an inline data URI
 * safe for embedding inside standalone SVG and Sharp PNG exports.
 */
export async function resolveQrLogoDataUri(input: {
  db: Database;
  workspaceId: string;
  logoUploadId: string | null | undefined;
  storage?: ObjectStorageAdapter | null;
}): Promise<string | null> {
  if (!input.logoUploadId) return null;

  const [upload] = await input.db
    .select({
      id: uploads.id,
      r2Key: uploads.r2Key,
      variants: uploads.variants,
      isPrivate: uploads.isPrivate,
      status: uploads.status,
      size: uploads.size,
    })
    .from(uploads)
    .where(
      and(
        eq(uploads.id, input.logoUploadId),
        eq(uploads.workspaceId, input.workspaceId),
        eq(uploads.isPrivate, false)
      )
    )
    .limit(1);

  if (!upload || upload.status === "FAILED") {
    return null;
  }

  const storage =
    input.storage !== undefined
      ? input.storage
      : isStorageConfigured()
        ? createR2StorageAdapter()
        : null;
  if (!storage) {
    return null;
  }

  const env = getEnv();
  const preferredKey = upload.variants?.sm?.r2Key ?? upload.r2Key;
  if (!preferredKey) return null;

  try {
    const rawBuf = await storage.getObjectBuffer(preferredKey);
    if (rawBuf.byteLength === 0 || rawBuf.byteLength > env.QR_LOGO_MAX_BYTES) {
      logger.warn(
        { uploadId: upload.id, bytes: rawBuf.byteLength, limit: env.QR_LOGO_MAX_BYTES },
        "QR center logo exceeded byte bounds"
      );
      return null;
    }

    const pngBuf = await sharp(rawBuf, { limitInputPixels: env.UPLOAD_MAX_INPUT_PIXELS })
      .rotate()
      .resize({ width: 160, height: 160, fit: "cover" })
      .png({ compressionLevel: 9 })
      .toBuffer();

    return `data:image/png;base64,${pngBuf.toString("base64")}`;
  } catch (error) {
    logger.warn({ err: error, uploadId: upload.id }, "Could not load QR center logo from storage");
    return null;
  }
}

function isInsideFinderZone(row: number, col: number, size: number): boolean {
  const inTopLeft = row < 7 && col < 7;
  const inTopRight = row < 7 && col >= size - 7;
  const inBottomLeft = row >= size - 7 && col < 7;
  return inTopLeft || inTopRight || inBottomLeft;
}

function renderFinderEye(
  originX: number,
  originY: number,
  moduleSize: number,
  fillRef: string,
  bgColor: string,
  frameShape: QrDesignConfig["eyeFrameShape"],
  pupilShape: QrDesignConfig["eyePupilShape"]
): string {
  const outer = 7 * moduleSize;
  const innerCut = 5 * moduleSize;
  const pupil = 3 * moduleSize;

  const frameRx =
    frameShape === "circle"
      ? outer / 2
      : frameShape === "rounded"
        ? moduleSize * 1.6
        : 0;
  const cutRx =
    frameShape === "circle"
      ? innerCut / 2
      : frameShape === "rounded"
        ? moduleSize * 1.1
        : 0;
  const pupilRx =
    pupilShape === "dot"
      ? pupil / 2
      : pupilShape === "rounded"
        ? moduleSize * 0.75
        : 0;

  return [
    `<rect x="${originX}" y="${originY}" width="${outer}" height="${outer}" rx="${frameRx}" fill="${fillRef}"/>`,
    `<rect x="${originX + moduleSize}" y="${originY + moduleSize}" width="${innerCut}" height="${innerCut}" rx="${cutRx}" fill="${escapeXml(bgColor)}"/>`,
    `<rect x="${originX + 2 * moduleSize}" y="${originY + 2 * moduleSize}" width="${pupil}" height="${pupil}" rx="${pupilRx}" fill="${fillRef}"/>`,
  ].join("");
}

/**
 * Generates a crisp, standalone custom-styled SVG QR code with configurable module shapes,
 * finder eye geometry, optional linear gradient, optional center cutout, and optional frame.
 */
export function buildQrSvg(
  contentUrl: string,
  rawDesign: QrDesignConfig,
  options: { logoDataUri?: string | null } = {}
): string {
  const design = migrateQrDesign(rawDesign);
  const catalog = getQrStyleCatalog();
  const hasCenterCutout = Boolean(options.logoDataUri);
  const qr = QRCode.create(contentUrl.trim() || "/", {
    errorCorrectionLevel: hasCenterCutout ? "H" : "M",
  });

  const matrixSize = qr.modules.size;
  const quietZone = 4;
  const moduleSize = 10;
  const qrBoxSize = (matrixSize + quietZone * 2) * moduleSize;

  const hasFrame = design.frameStyle !== "none";
  const framePad = design.frameStyle === "card_badge" ? 24 : 12;
  const footerHeight = hasFrame ? 54 : 0;
  const totalWidth = qrBoxSize + (hasFrame ? framePad * 2 : 0);
  const totalHeight = qrBoxSize + (hasFrame ? framePad * 2 + footerHeight : 0);
  const offsetX = hasFrame ? framePad : 0;
  const offsetY = hasFrame ? framePad : 0;

  const useGradient = Boolean(design.fgGradientEnd);
  const fillRef = useGradient ? "url(#llQrGrad)" : escapeXml(design.fgColor);
  const defs = useGradient
    ? `<defs><linearGradient id="llQrGrad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${escapeXml(design.fgColor)}"/><stop offset="100%" stop-color="${escapeXml(design.fgGradientEnd!)}"/></linearGradient></defs>`
    : "";

  const centerStart = Math.floor(matrixSize * 0.4);
  const centerEnd = Math.ceil(matrixSize * 0.6);

  const moduleElements: string[] = [];
  for (let row = 0; row < matrixSize; row++) {
    for (let col = 0; col < matrixSize; col++) {
      if (!qr.modules.get(row, col)) continue;
      if (isInsideFinderZone(row, col, matrixSize)) continue;
      if (
        hasCenterCutout &&
        row >= centerStart &&
        row < centerEnd &&
        col >= centerStart &&
        col < centerEnd
      ) {
        continue;
      }

      const x = offsetX + (col + quietZone) * moduleSize;
      const y = offsetY + (row + quietZone) * moduleSize;

      if (design.moduleShape === "dots") {
        const cx = x + moduleSize / 2;
        const cy = y + moduleSize / 2;
        const r = moduleSize * 0.44;
        moduleElements.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fillRef}"/>`);
      } else if (design.moduleShape === "rounded") {
        const inset = 0.6;
        const size = moduleSize - inset * 2;
        moduleElements.push(
          `<rect x="${x + inset}" y="${y + inset}" width="${size}" height="${size}" rx="${size * 0.35}" fill="${fillRef}"/>`
        );
      } else if (design.moduleShape === "diamond") {
        const cx = x + moduleSize / 2;
        const cy = y + moduleSize / 2;
        const half = moduleSize * 0.48;
        moduleElements.push(
          `<polygon points="${cx},${cy - half} ${cx + half},${cy} ${cx},${cy + half} ${cx - half},${cy}" fill="${fillRef}"/>`
        );
      } else {
        moduleElements.push(
          `<rect x="${x}" y="${y}" width="${moduleSize}" height="${moduleSize}" fill="${fillRef}"/>`
        );
      }
    }
  }

  const eyeOrigins = [
    [offsetX + quietZone * moduleSize, offsetY + quietZone * moduleSize],
    [offsetX + (quietZone + matrixSize - 7) * moduleSize, offsetY + quietZone * moduleSize],
    [offsetX + quietZone * moduleSize, offsetY + (quietZone + matrixSize - 7) * moduleSize],
  ];
  const eyesMarkup = eyeOrigins
    .map(([ex, ey]) =>
      renderFinderEye(
        ex,
        ey,
        moduleSize,
        fillRef,
        design.bgColor,
        design.eyeFrameShape,
        design.eyePupilShape
      )
    )
    .join("");

  let logoMarkup = "";
  if (options.logoDataUri) {
    const cutoutPx = (centerEnd - centerStart) * moduleSize;
    const lx = offsetX + (quietZone + centerStart) * moduleSize;
    const ly = offsetY + (quietZone + centerStart) * moduleSize;
    logoMarkup = `<rect x="${lx - 3}" y="${ly - 3}" width="${cutoutPx + 6}" height="${cutoutPx + 6}" rx="8" fill="${escapeXml(design.bgColor)}"/><image href="${escapeXml(options.logoDataUri)}" x="${lx}" y="${ly}" width="${cutoutPx}" height="${cutoutPx}" preserveAspectRatio="xMidYMid slice"/>`;
  }

  let frameMarkup = "";
  const label = (design.frameLabel ?? "").trim() || catalog.defaults.frameLabel;
  if (design.frameStyle === "pill_bottom") {
    const maxPillW = Math.max(160, totalWidth - 36);
    const pillW = Math.min(maxPillW, Math.max(160, Math.ceil(label.length * 10.5) + 52));
    const pillX = (totalWidth - pillW) / 2;
    const pillY = offsetY + qrBoxSize + 8;
    const pillFontSize = pillW >= maxPillW && label.length > 22 ? 14 : 16;
    frameMarkup = `<rect x="${pillX}" y="${pillY}" width="${pillW}" height="38" rx="19" fill="${fillRef}"/><text x="${totalWidth / 2}" y="${pillY + 24}" text-anchor="middle" fill="${escapeXml(design.bgColor)}" font-family="${escapeXml(DESIGN_TOKENS.fontSans)}" font-size="${pillFontSize}" font-weight="700">${escapeXml(label)}</text>`;
  } else if (design.frameStyle === "card_badge") {
    const textY = offsetY + qrBoxSize + 36;
    frameMarkup = `<rect x="4" y="4" width="${totalWidth - 8}" height="${totalHeight - 8}" rx="28" fill="none" stroke="${escapeXml(design.fgColor)}" stroke-opacity="0.18" stroke-width="3"/><text x="${totalWidth / 2}" y="${textY}" text-anchor="middle" fill="${escapeXml(design.fgColor)}" font-family="${escapeXml(DESIGN_TOKENS.fontSans)}" font-size="18" font-weight="700">${escapeXml(label)}</text>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${totalHeight}" width="${totalWidth}" height="${totalHeight}" role="img" aria-label="QR code">${defs}<rect width="${totalWidth}" height="${totalHeight}" rx="${hasFrame ? 28 : 16}" fill="${escapeXml(design.bgColor)}"/>${moduleElements.join("")}${eyesMarkup}${logoMarkup}${frameMarkup}</svg>`;
}

export async function renderQrPngBuffer(
  contentUrl: string,
  design: QrDesignConfig,
  options: { width?: number; logoDataUri?: string | null } = {}
): Promise<Buffer> {
  const { pngExport } = getQrStyleCatalog();
  const svg = buildQrSvg(contentUrl, design, { logoDataUri: options.logoDataUri });
  const targetWidth = Math.min(
    pngExport.maxWidth,
    Math.max(pngExport.minWidth, options.width ?? pngExport.defaultWidth)
  );
  return sharp(Buffer.from(svg, "utf-8")).resize(targetWidth).png().toBuffer();
}

export function buildDynamicQrPublicUrl(shortCode: string): string {
  const env = getEnv();
  return `${env.PUBLIC_URL.replace(/\/$/, "")}/q/${encodeURIComponent(shortCode)}`;
}

/**
 * Handles GET /q/[code] for dynamic QR codes.
 * - Resolves live destination URL (PROFILE, BLOCK, SHORTLINK, or CUSTOM_URL).
 * - Rejects soft-deleted owners, suspended profiles, and hidden/gated block bypasses.
 * - Continues redirecting in LITE mode per v1.1 §2.4 so printed QR materials never break.
 * - Applies bot filtering + 30-min Redis dedup before incrementing scan_count or enqueueing analytics.
 */
export async function handleDynamicQrRedirect(
  request: Request,
  rawCode: string,
  options: {
    db?: Database;
    now?: Date;
    cacheRedis?: Redis;
    queueRedis?: Redis;
    analyticsListKey?: string;
  } = {}
): Promise<Response> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const code = rawCode.trim().toLowerCase();

  if (!code || code.length > env.SHORTLINK_CODE_MAX_LENGTH) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store",
      },
    });
  }

  const [record] = await db
    .select({
      qr: qrCodes,
      workspace: workspaces,
      ownerDeletedAt: users.deletedAt,
    })
    .from(qrCodes)
    .innerJoin(workspaces, eq(workspaces.id, qrCodes.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(eq(qrCodes.shortCode, code))
    .limit(1);

  if (
    !record ||
    !record.qr.isDynamic ||
    record.ownerDeletedAt ||
    record.workspace.subscriptionStatus === "PROSPECT"
  ) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store",
      },
    });
  }

  let resolvedUrl = record.qr.destinationUrl;
  let analyticsProfileId = record.qr.profileId;

  if (record.qr.targetType === "PROFILE" && record.qr.profileId) {
    const [profileRow] = await db
      .select({
        id: profiles.id,
        slug: profiles.slug,
        isSuspended: profiles.isSuspended,
      })
      .from(profiles)
      .where(eq(profiles.id, record.qr.profileId))
      .limit(1);

    if (!profileRow) {
      return new Response("Not found", {
        status: 404,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "private, no-store",
        },
      });
    }
    if (profileRow.isSuspended) {
      return new Response(renderUnavailableHtml(env.APP_NAME), {
        status: 451,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-store",
          "X-Robots-Tag": "noindex, nofollow",
        },
      });
    }
    resolvedUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(profileRow.slug)}`;
  } else if (record.qr.targetType === "BLOCK" && record.qr.blockId) {
    const [blockRow] = await db
      .select({
        block: blocks,
        profile: profiles,
      })
      .from(blocks)
      .innerJoin(profiles, eq(profiles.id, blocks.profileId))
      .where(
        and(
          eq(blocks.id, record.qr.blockId),
          eq(blocks.isHidden, false),
          isNull(blocks.deletedAt)
        )
      )
      .limit(1);

    if (
      !blockRow ||
      !(await isBlockContainerPubliclyVisible(db, blockRow.block, now))
    ) {
      return new Response("Not found", {
        status: 404,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "private, no-store",
        },
      });
    }
    if (blockRow.profile.workspaceId !== record.qr.workspaceId) {
      return new Response("Not found", {
        status: 404,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "private, no-store",
        },
      });
    }
    if (blockRow.profile.isSuspended) {
      return new Response(renderUnavailableHtml(env.APP_NAME), {
        status: 451,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-store",
          "X-Robots-Tag": "noindex, nofollow",
        },
      });
    }

    analyticsProfileId = blockRow.profile.id;
    const profileUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(blockRow.profile.slug)}`;
    // Never bypass access gates on a gated block — send visitors to the bio page so the gate runs
    const isDirectHttpUrl =
      !blockRow.block.gateConfig &&
      blockRow.block.url &&
      (blockRow.block.url.startsWith("https://") || blockRow.block.url.startsWith("http://"));
    resolvedUrl = isDirectHttpUrl ? blockRow.block.url! : profileUrl;
  } else if (record.qr.targetType === "SHORTLINK" && record.qr.shortLinkId) {
    const [linkRow] = await db
      .select({
        link: shortLinks,
        domain: customDomains,
      })
      .from(shortLinks)
      .leftJoin(customDomains, eq(customDomains.id, shortLinks.domainId))
      .where(eq(shortLinks.id, record.qr.shortLinkId))
      .limit(1);

    if (!linkRow || !linkRow.link.isActive) {
      return new Response("Not found", {
        status: 404,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "private, no-store",
        },
      });
    }
    if (isUnsafeVerdict(linkRow.link.lastVerdict)) {
      return new Response(renderUnavailableHtml(env.APP_NAME), {
        status: 451,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-store",
          "X-Robots-Tag": "noindex, nofollow",
        },
      });
    }
    const activeCustomHost =
      linkRow.domain?.status === "ACTIVE" && record.workspace.plan === "PRO"
        ? linkRow.domain.hostname
        : null;
    resolvedUrl = buildShortLinkPublicUrl(linkRow.link.code, activeCustomHost);
    analyticsProfileId = analyticsProfileId ?? linkRow.link.profileId;
  }

  const shouldCount = await shouldCountServerRedirectHit({
    eventType: "QR_SCAN",
    targetKey: record.qr.id,
    headers: request.headers,
    now,
    cacheRedis: options.cacheRedis,
  });

  if (shouldCount) {
    await db
      .update(qrCodes)
      .set({
        scanCount: sql`${qrCodes.scanCount} + 1`,
        updatedAt: now,
      })
      .where(eq(qrCodes.id, record.qr.id));

    if (!analyticsProfileId) {
      const [primaryProfile] = await db
        .select({ id: profiles.id })
        .from(profiles)
        .where(eq(profiles.workspaceId, record.workspace.id))
        .orderBy(asc(profiles.createdAt))
        .limit(1);
      analyticsProfileId = primaryProfile?.id ?? null;
    }

    if (analyticsProfileId) {
      const pageMode = isWorkspaceFullAccess(record.workspace, now) ? "FULL" : "LITE";
      await enqueueServerAnalyticsEvent({
        profileId: analyticsProfileId,
        eventType: "QR_SCAN",
        targetId: record.qr.id,
        pageMode,
        headers: request.headers,
        now,
        cacheRedis: options.cacheRedis,
        queueRedis: options.queueRedis,
        listKey: options.analyticsListKey,
        alreadyDeduplicated: true,
      }).catch((err) => {
        logger.warn({ err, qrCodeId: record.qr.id }, "QR scan analytics enqueue failed");
      });
    }
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: resolvedUrl,
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
