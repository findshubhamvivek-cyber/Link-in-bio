import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import type Redis from "ioredis";
import sharp from "sharp";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import {
  blocks,
  instagramConnections,
  profiles,
  profileTabs,
  uploads,
  users,
  workspaces,
} from "@/db/schema";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import {
  fetchPinnedBinaryWithCap,
  readResponseBufferWithCap,
} from "@/lib/growth/importer";
import { logger } from "@/lib/logger";
import { getCacheRedis } from "@/lib/redis";
import type { InstagramBlockData } from "@/lib/schemas/bio";
import { pruneInstagramMirroredUploads } from "@/lib/storage/cleanup";
import {
  createR2StorageAdapter,
  isStorageConfigured,
  type ObjectStorageAdapter,
} from "@/lib/storage/s3";
import { evaluateContentRules } from "@/lib/trust/content-rules";
import {
  decryptSecret,
  encryptSecret,
  isTokenEncryptionConfigured,
} from "@/lib/trust/encryption";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";
import { isUnsafeVerdict, scanOutboundUrl } from "@/lib/trust/web-risk";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";

const OAUTH_STATE_PREFIX = "ig:oauth_state:";
const MS_PER_DAY = 86_400_000;
const CAPTION_URL_REGEX = new RegExp("https?" + "://[^\\s<>\"'\\)\\]]+", "i");

export interface InstagramOAuthStatePayload {
  userId: string;
  workspaceId: string;
  profileId: string;
}

export interface InstagramMediaApiItem {
  id: string;
  caption?: string;
  media_type?: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM" | string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp?: string;
}

export function isInstagramOAuthConfigured(): boolean {
  const env = getEnv();
  return Boolean(env.META_APP_ID && env.META_APP_SECRET && isTokenEncryptionConfigured());
}

export function buildInstagramCallbackUrl(): string {
  const env = getEnv();
  return `${env.APP_URL.replace(/\/$/, "")}/api/integrations/instagram/callback`;
}

function isValidHttpsUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Generates a CSRF-protected Meta Instagram Business OAuth URL backed by a single-use
 * nonce in `redis-cache`.
 */
export async function createInstagramOAuthAuthorizeUrl(
  payload: InstagramOAuthStatePayload,
  options: { cacheRedis?: Redis } = {}
): Promise<{ authorizeUrl: string; state: string }> {
  const env = getEnv();
  if (!env.META_APP_ID || !env.META_APP_SECRET) {
    throw new Error("Instagram OAuth credentials (META_APP_ID / META_APP_SECRET) are not configured.");
  }
  if (!isTokenEncryptionConfigured()) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be configured before connecting Instagram.");
  }

  const state = randomBytes(24).toString("hex");
  const redis = options.cacheRedis ?? getCacheRedis();
  await redis.set(
    `${OAUTH_STATE_PREFIX}${state}`,
    JSON.stringify(payload),
    "EX",
    env.INSTAGRAM_OAUTH_STATE_TTL_SECONDS
  );

  const url = new URL(env.META_OAUTH_AUTHORIZE_URL);
  url.searchParams.set("client_id", env.META_APP_ID);
  url.searchParams.set("redirect_uri", buildInstagramCallbackUrl());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "instagram_business_basic");
  url.searchParams.set("state", state);

  return { authorizeUrl: url.toString(), state };
}

/**
 * Atomically consumes a single-use OAuth CSRF state nonce from `redis-cache` via GETDEL.
 */
export async function consumeInstagramOAuthState(
  state: string,
  options: { cacheRedis?: Redis } = {}
): Promise<InstagramOAuthStatePayload | null> {
  const clean = state.trim();
  if (!/^[0-9a-f]{32,128}$/i.test(clean)) {
    return null;
  }

  const redis = options.cacheRedis ?? getCacheRedis();
  const key = `${OAUTH_STATE_PREFIX}${clean}`;
  const raw = await redis.getdel(key);
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<InstagramOAuthStatePayload>;
    if (!parsed.userId || !parsed.workspaceId || !parsed.profileId) {
      return null;
    }
    return {
      userId: parsed.userId,
      workspaceId: parsed.workspaceId,
      profileId: parsed.profileId,
    };
  } catch {
    return null;
  }
}

/**
 * Exchanges an OAuth authorization code for a long-lived Instagram Business access token
 * and fetches the connected Instagram user profile.
 */
export async function exchangeInstagramCodeForLongLivedToken(
  code: string,
  options: {
    fetcher?: typeof fetch;
    appId?: string;
    appSecret?: string;
  } = {}
): Promise<{
  igUserId: string;
  igUsername: string;
  accessToken: string;
  expiresInSeconds: number;
}> {
  const env = getEnv();
  const fetcher = options.fetcher ?? fetch;
  const appId = options.appId ?? env.META_APP_ID;
  const appSecret = options.appSecret ?? env.META_APP_SECRET;
  if (!appId || !appSecret) {
    throw new Error("Instagram OAuth app credentials are not configured.");
  }

  const formBody = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    grant_type: "authorization_code",
    redirect_uri: buildInstagramCallbackUrl(),
    code,
  });

  const shortResp = await fetcher(env.META_TOKEN_EXCHANGE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formBody.toString(),
    signal: AbortSignal.timeout(env.INSTAGRAM_API_TIMEOUT_MS),
  });
  const shortJson = (await shortResp.json().catch(() => ({}))) as {
    access_token?: string;
    user_id?: string | number;
    error_message?: string;
  };
  if (!shortResp.ok || !shortJson.access_token) {
    throw new Error(
      shortJson.error_message || `Instagram token exchange failed (${shortResp.status}).`
    );
  }

  const graphBase = env.META_GRAPH_API_BASE_URL.replace(/\/$/, "");
  const longUrl = new URL(`${graphBase}/access_token`);
  longUrl.searchParams.set("grant_type", "ig_exchange_token");
  longUrl.searchParams.set("client_secret", appSecret);
  longUrl.searchParams.set("access_token", shortJson.access_token);

  const longResp = await fetcher(longUrl.toString(), {
    method: "GET",
    signal: AbortSignal.timeout(env.INSTAGRAM_API_TIMEOUT_MS),
  });
  const longJson = (await longResp.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: { message?: string };
  };
  if (!longResp.ok || !longJson.access_token) {
    throw new Error(
      longJson.error?.message || `Instagram long-lived token exchange failed (${longResp.status}).`
    );
  }

  const meUrl = new URL(`${graphBase}/me`);
  meUrl.searchParams.set("fields", "id,username");
  meUrl.searchParams.set("access_token", longJson.access_token);
  const meResp = await fetcher(meUrl.toString(), {
    method: "GET",
    signal: AbortSignal.timeout(env.INSTAGRAM_API_TIMEOUT_MS),
  });
  const meJson = (await meResp.json().catch(() => ({}))) as {
    id?: string;
    username?: string;
    error?: { message?: string };
  };
  if (!meResp.ok || !meJson.id) {
    throw new Error(
      meJson.error?.message || `Failed to load Instagram profile identity (${meResp.status}).`
    );
  }

  return {
    igUserId: String(meJson.id),
    igUsername: (meJson.username || String(meJson.id)).trim(),
    accessToken: longJson.access_token,
    expiresInSeconds:
      typeof longJson.expires_in === "number" && longJson.expires_in > 0
        ? longJson.expires_in
        : env.INSTAGRAM_DEFAULT_TOKEN_TTL_SECONDS,
  };
}

export async function upsertInstagramConnection(input: {
  workspaceId: string;
  profileId: string;
  igUserId: string;
  igUsername: string;
  accessToken: string;
  expiresInSeconds: number;
  db?: Database;
  now?: Date;
}) {
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();
  const accessTokenEnc = encryptSecret(input.accessToken);
  const tokenExpiresAt = new Date(now.getTime() + input.expiresInSeconds * 1000);

  const [saved] = await db
    .insert(instagramConnections)
    .values({
      workspaceId: input.workspaceId,
      profileId: input.profileId,
      igUserId: input.igUserId,
      igUsername: input.igUsername,
      accessTokenEnc,
      tokenExpiresAt,
      autoSyncEnabled: true,
      lastError: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: instagramConnections.profileId,
      set: {
        workspaceId: input.workspaceId,
        igUserId: input.igUserId,
        igUsername: input.igUsername,
        accessTokenEnc,
        tokenExpiresAt,
        lastError: null,
        updatedAt: now,
      },
    })
    .returning();

  return saved;
}

/**
 * Extracts the first valid public HTTP(S) URL from an Instagram caption and filters it
 * against content rules and Google Web Risk when `web_risk_enforce_block` is enabled.
 */
export async function extractSafeCaptionUrl(
  caption: string | undefined,
  options: { db?: Database } = {}
): Promise<string | undefined> {
  if (!caption) return undefined;
  const match = caption.match(CAPTION_URL_REGEX);
  if (!match) return undefined;

  const cleaned = match[0].replace(/[.,!?;:]+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return undefined;
  }

  const ruleCheck = evaluateContentRules({ urls: [parsed.toString()] });
  if (ruleCheck.flagged) {
    logger.warn(
      { reasons: ruleCheck.reasons },
      "Skipped content-rule-flagged URL extracted from Instagram caption"
    );
    return undefined;
  }

  const db = options.db ?? getDb();
  const scan = await scanOutboundUrl(parsed.toString(), { db });
  const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", db);
  if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
    logger.warn(
      { verdict: scan.verdict, urlHash: scan.urlHash },
      "Skipped unsafe URL extracted from Instagram caption"
    );
    return undefined;
  }

  return parsed.toString();
}

async function mirrorInstagramThumbnailToR2(input: {
  sourceImageUrl: string;
  workspaceId: string;
  uploadedByUserId: string;
  profileId: string;
  postId: string;
  db: Database;
  storage: ObjectStorageAdapter | null;
  customFetcher?: typeof fetch;
}): Promise<{ publicUrl: string; r2Key: string | null }> {
  if (!isValidHttpsUrl(input.sourceImageUrl)) {
    throw new Error("Instagram thumbnail URL must use HTTPS.");
  }

  if (!input.storage) {
    return { publicUrl: input.sourceImageUrl, r2Key: null };
  }

  const env = getEnv();
  let rawBuf: Buffer;

  if (input.customFetcher) {
    const resp = await input.customFetcher(input.sourceImageUrl, {
      method: "GET",
      signal: AbortSignal.timeout(env.INSTAGRAM_API_TIMEOUT_MS),
    });
    if (!resp.ok) {
      throw new Error(`Failed to fetch Instagram thumbnail (${resp.status}).`);
    }
    rawBuf = await readResponseBufferWithCap(resp, env.UPLOAD_MAX_BYTES);
  } else {
    const pinnedRes = await fetchPinnedBinaryWithCap(input.sourceImageUrl, {
      timeoutMs: env.INSTAGRAM_API_TIMEOUT_MS,
      maxBytes: env.UPLOAD_MAX_BYTES,
      requireHttps: true,
    });
    if (pinnedRes.status < 200 || pinnedRes.status >= 300) {
      throw new Error(`Failed to fetch Instagram thumbnail (${pinnedRes.status}).`);
    }
    rawBuf = pinnedRes.buffer;
  }

  if (rawBuf.length === 0 || rawBuf.length > env.UPLOAD_MAX_BYTES) {
    throw new Error("Instagram thumbnail exceeded allowed size bounds.");
  }

  const mdWidth =
    env.UPLOAD_VARIANT_WIDTHS.find((w) => w.name === "md")?.width ??
    env.UPLOAD_VARIANT_WIDTHS[0]?.width ??
    640;

  const webpBuf = await sharp(rawBuf, { limitInputPixels: env.UPLOAD_MAX_INPUT_PIXELS })
    .rotate()
    .resize({ width: mdWidth, withoutEnlargement: true })
    .webp({ quality: env.UPLOAD_WEBP_QUALITY })
    .toBuffer();

  const safePostId = input.postId.replace(/[^a-zA-Z0-9_-]+/g, "").slice(0, 64) || "post";
  const r2Key = `ig-mirror/${input.workspaceId}/${input.profileId}/${safePostId}.webp`;
  const publicUrl = await input.storage.putObjectBuffer(r2Key, webpBuf, "image/webp");

  // Track mirrored object in `uploads` so GDPR account hard-delete cleans up R2 objects cleanly
  const [existingUpload] = await input.db
    .select({ id: uploads.id })
    .from(uploads)
    .where(and(eq(uploads.workspaceId, input.workspaceId), eq(uploads.r2Key, r2Key)))
    .limit(1);

  if (existingUpload) {
    await input.db
      .update(uploads)
      .set({ publicUrl, size: webpBuf.length, status: "READY" })
      .where(eq(uploads.id, existingUpload.id));
  } else {
    await input.db.insert(uploads).values({
      workspaceId: input.workspaceId,
      uploadedByUserId: input.uploadedByUserId,
      r2Key,
      publicUrl,
      isPrivate: false,
      originalFilename: `${safePostId}.webp`,
      mime: "image/webp",
      size: webpBuf.length,
      status: "READY",
    });
  }

  return { publicUrl, r2Key };
}

/**
 * Syncs recent Instagram Business media for a connected profile:
 * - Skips cleanly when `instagram_sync_enabled` is off, owner is deleted, profile suspended, or workspace is in Lite mode
 * - Mirrors post thumbnails into WebP on R2 with SSRF + byte cap + pixel-bomb guards, and prunes stale mirrors
 * - Validates permalinks, evaluates content rules, and extracts first Web-Risk-verified URL from each caption
 * - Atomically upserts the profile's `INSTAGRAM` block (aligned with default tab & layout) and marks dirty
 */
export async function syncInstagramProfile(
  profileId: string,
  options: {
    db?: Database;
    fetcher?: typeof fetch;
    storage?: ObjectStorageAdapter | null;
    now?: Date;
  } = {}
): Promise<{
  skipped: boolean;
  reason?: string;
  syncedCount: number;
  blockId?: string;
}> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const fetcher = options.fetcher ?? fetch;

  const featureEnabled = await isFeatureEnabled("instagram_sync_enabled", db);
  if (!featureEnabled) {
    return { skipped: true, reason: "feature_disabled", syncedCount: 0 };
  }

  const [record] = await db
    .select({
      connection: instagramConnections,
      profile: profiles,
      workspace: workspaces,
      ownerDeletedAt: users.deletedAt,
    })
    .from(instagramConnections)
    .innerJoin(profiles, eq(profiles.id, instagramConnections.profileId))
    .innerJoin(workspaces, eq(workspaces.id, instagramConnections.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(eq(instagramConnections.profileId, profileId))
    .limit(1);

  if (!record || record.ownerDeletedAt || record.profile.isSuspended) {
    return { skipped: true, reason: "not_connected", syncedCount: 0 };
  }

  // Lite mode preservation (v1.1 §2.4): pause sync while preserving existing synced items
  if (!isWorkspaceFullAccess(record.workspace, now)) {
    return { skipped: true, reason: "lite_mode", syncedCount: 0 };
  }

  const storage =
    options.storage !== undefined
      ? options.storage
      : isStorageConfigured()
        ? createR2StorageAdapter()
        : null;

  try {
    const accessToken = decryptSecret(record.connection.accessTokenEnc);
    const graphBase = env.META_GRAPH_API_BASE_URL.replace(/\/$/, "");
    const mediaUrl = new URL(
      `${graphBase}/${encodeURIComponent(record.connection.igUserId)}/media`
    );
    mediaUrl.searchParams.set(
      "fields",
      "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp"
    );
    mediaUrl.searchParams.set("limit", String(env.INSTAGRAM_MAX_IMPORT_POSTS));
    mediaUrl.searchParams.set("access_token", accessToken);

    const mediaResp = await fetcher(mediaUrl.toString(), {
      method: "GET",
      signal: AbortSignal.timeout(env.INSTAGRAM_API_TIMEOUT_MS),
    });
    const mediaJson = (await mediaResp.json().catch(() => ({}))) as {
      data?: InstagramMediaApiItem[];
      error?: { message?: string };
    };
    if (!mediaResp.ok || !Array.isArray(mediaJson.data)) {
      throw new Error(
        mediaJson.error?.message || `Instagram Graph media fetch failed (${mediaResp.status}).`
      );
    }

    const syncedItems: InstagramBlockData["items"] = [];
    const activeMirrorKeys: string[] = [];

    for (const post of mediaJson.data.slice(0, env.INSTAGRAM_MAX_IMPORT_POSTS)) {
      const rawMediaUrl =
        post.media_type === "VIDEO"
          ? (post.thumbnail_url ?? post.media_url)
          : (post.media_url ?? post.thumbnail_url);

      if (!post.id || !isValidHttpsUrl(rawMediaUrl) || !isValidHttpsUrl(post.permalink)) {
        continue;
      }

      const safeCaption = post.caption ? post.caption.trim().slice(0, 400) : undefined;
      const captionRuleCheck = evaluateContentRules({
        urls: [post.permalink],
        texts: safeCaption ? [safeCaption] : [],
      });
      if (captionRuleCheck.flagged) {
        logger.warn(
          { profileId: record.profile.id, postId: post.id, reasons: captionRuleCheck.reasons },
          "Skipped Instagram post matching Trust & Safety content rules"
        );
        continue;
      }

      let mirroredUrl = rawMediaUrl;
      try {
        const mirrored = await mirrorInstagramThumbnailToR2({
          sourceImageUrl: rawMediaUrl,
          workspaceId: record.workspace.id,
          uploadedByUserId: record.workspace.ownerId,
          profileId: record.profile.id,
          postId: post.id,
          db,
          storage,
          customFetcher: options.fetcher,
        });
        mirroredUrl = mirrored.publicUrl;
        if (mirrored.r2Key) {
          activeMirrorKeys.push(mirrored.r2Key);
        }
      } catch (mirrorErr) {
        logger.warn(
          { err: mirrorErr, profileId: record.profile.id, postId: post.id },
          "Falling back to direct Instagram media URL after thumbnail mirror failure"
        );
      }

      const extractedUrl = await extractSafeCaptionUrl(safeCaption, { db });
      syncedItems.push({
        id: post.id.slice(0, 80),
        caption: safeCaption,
        mediaUrl: mirroredUrl,
        permalink: post.permalink,
        extractedUrl,
      });
    }

    const blockData: InstagramBlockData = {
      v: 1,
      columns: 3,
      items: syncedItems,
    };

    // Atomically lock profile row so orderKey, default tabId, and layout stay consistent
    const targetBlockId = await db.transaction(async (tx) => {
      await tx
        .select({ id: profiles.id })
        .from(profiles)
        .where(eq(profiles.id, record.profile.id))
        .for("update");

      let resolvedBlockId = record.connection.syncBlockId;
      if (resolvedBlockId) {
        const [existingBlock] = await tx
          .select({ id: blocks.id, data: blocks.data })
          .from(blocks)
          .where(
            and(
              eq(blocks.id, resolvedBlockId),
              eq(blocks.profileId, record.profile.id),
              isNull(blocks.deletedAt)
            )
          )
          .limit(1);

        if (existingBlock) {
          const existingColumns =
            existingBlock.data &&
            typeof existingBlock.data === "object" &&
            "columns" in existingBlock.data &&
            existingBlock.data.columns === 2
              ? 2
              : 3;

          await tx
            .update(blocks)
            .set({
              layout: existingColumns === 2 ? "grid_2" : "grid_3",
              data: { ...blockData, columns: existingColumns },
              updatedAt: now,
            })
            .where(eq(blocks.id, existingBlock.id));
          return existingBlock.id;
        }
        resolvedBlockId = null;
      }

      const [defaultTab] = await tx
        .select({ id: profileTabs.id })
        .from(profileTabs)
        .where(and(eq(profileTabs.profileId, record.profile.id), eq(profileTabs.isDefault, true)))
        .limit(1);

      const [latest] = await tx
        .select({ orderKey: blocks.orderKey })
        .from(blocks)
        .where(and(eq(blocks.profileId, record.profile.id), isNull(blocks.deletedAt)))
        .orderBy(desc(blocks.orderKey))
        .limit(1);

      const parsed = latest ? Number.parseInt(latest.orderKey, 10) : 0;
      const nextOrderKey = String(Number.isFinite(parsed) ? parsed + 1 : 1).padStart(6, "0");

      const [createdBlock] = await tx
        .insert(blocks)
        .values({
          profileId: record.profile.id,
          tabId: defaultTab?.id ?? null,
          type: "INSTAGRAM",
          layout: "grid_3",
          title: `@${record.connection.igUsername}`,
          url: null,
          data: blockData,
          orderKey: nextOrderKey,
        })
        .returning({ id: blocks.id });

      return createdBlock.id;
    });

    await db
      .update(instagramConnections)
      .set({
        syncBlockId: targetBlockId,
        lastSyncedAt: now,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(instagramConnections.id, record.connection.id));

    // Prune stale mirrored thumbnails for posts that rolled off the feed
    if (storage) {
      await pruneInstagramMirroredUploads({
        db,
        workspaceId: record.workspace.id,
        profileId: record.profile.id,
        keepR2Keys: activeMirrorKeys,
        storage,
      }).catch((err) => {
        logger.warn({ err, profileId: record.profile.id }, "Failed to prune stale Instagram mirrors");
      });
    }

    await markProfileDirty({ profileId: record.profile.id, slug: record.profile.slug });

    return {
      skipped: false,
      syncedCount: syncedItems.length,
      blockId: targetBlockId,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Instagram sync failed.";
    await db
      .update(instagramConnections)
      .set({ lastError: message.slice(0, 300), updatedAt: now })
      .where(eq(instagramConnections.id, record.connection.id));
    throw error;
  }
}

/**
 * Scheduled BullMQ worker: syncs oldest-synced auto-sync-enabled Instagram connections
 * for active non-deleted workspaces when `instagram_sync_enabled` is true.
 */
export async function syncAllEnabledInstagramConnections(
  options: {
    db?: Database;
    fetcher?: typeof fetch;
    storage?: ObjectStorageAdapter | null;
    now?: Date;
  } = {}
): Promise<{ checked: number; synced: number; skipped: number; failed: number }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const featureEnabled = await isFeatureEnabled("instagram_sync_enabled", db);
  if (!featureEnabled) {
    return { checked: 0, synced: 0, skipped: 0, failed: 0 };
  }

  const rows = await db
    .select({ profileId: instagramConnections.profileId })
    .from(instagramConnections)
    .innerJoin(workspaces, eq(workspaces.id, instagramConnections.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(and(eq(instagramConnections.autoSyncEnabled, true), isNull(users.deletedAt)))
    .orderBy(sql`${instagramConnections.lastSyncedAt} ASC NULLS FIRST`, asc(instagramConnections.createdAt))
    .limit(env.INSTAGRAM_SYNC_BATCH_SIZE);

  let synced = 0;
  let skipped = 0;
  let failed = 0;

  for (const row of rows) {
    try {
      const result = await syncInstagramProfile(row.profileId, options);
      if (result.skipped) skipped += 1;
      else synced += 1;
    } catch (error) {
      failed += 1;
      logger.warn(
        { err: error, profileId: row.profileId },
        "Instagram scheduled auto-sync failed for profile"
      );
    }
  }

  if (rows.length > 0) {
    logger.info(
      { checked: rows.length, synced, skipped, failed },
      "Completed scheduled Instagram Business sync sweep"
    );
  }

  return { checked: rows.length, synced, skipped, failed };
}

/**
 * Daily BullMQ worker: proactively refreshes non-expired long-lived Instagram tokens expiring within
 * `INSTAGRAM_TOKEN_REFRESH_THRESHOLD_DAYS` (ordered oldest-expiry first to avoid starvation).
 */
export async function refreshExpiringInstagramTokens(
  options: {
    db?: Database;
    fetcher?: typeof fetch;
    now?: Date;
  } = {}
): Promise<{ checked: number; refreshed: number; failed: number }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const fetcher = options.fetcher ?? fetch;

  const featureEnabled = await isFeatureEnabled("instagram_sync_enabled", db);
  if (!featureEnabled) {
    return { checked: 0, refreshed: 0, failed: 0 };
  }

  const threshold = new Date(
    now.getTime() + env.INSTAGRAM_TOKEN_REFRESH_THRESHOLD_DAYS * MS_PER_DAY
  );

  const expiring = await db
    .select({ conn: instagramConnections })
    .from(instagramConnections)
    .innerJoin(workspaces, eq(workspaces.id, instagramConnections.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(
      and(
        lte(instagramConnections.tokenExpiresAt, threshold),
        gt(instagramConnections.tokenExpiresAt, now),
        isNull(users.deletedAt)
      )
    )
    .orderBy(asc(instagramConnections.tokenExpiresAt))
    .limit(env.INSTAGRAM_REFRESH_BATCH_SIZE);

  let refreshed = 0;
  let failed = 0;
  const graphBase = env.META_GRAPH_API_BASE_URL.replace(/\/$/, "");

  for (const { conn } of expiring) {
    try {
      const currentToken = decryptSecret(conn.accessTokenEnc);
      const refreshUrl = new URL(`${graphBase}/refresh_access_token`);
      refreshUrl.searchParams.set("grant_type", "ig_refresh_token");
      refreshUrl.searchParams.set("access_token", currentToken);

      const resp = await fetcher(refreshUrl.toString(), {
        method: "GET",
        signal: AbortSignal.timeout(env.INSTAGRAM_API_TIMEOUT_MS),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        access_token?: string;
        expires_in?: number;
        error?: { message?: string };
      };
      if (!resp.ok || !json.access_token) {
        throw new Error(
          json.error?.message || `Instagram token refresh failed (${resp.status}).`
        );
      }

      const nextExpiresIn =
        typeof json.expires_in === "number" && json.expires_in > 0
          ? json.expires_in
          : env.INSTAGRAM_DEFAULT_TOKEN_TTL_SECONDS;

      await db
        .update(instagramConnections)
        .set({
          accessTokenEnc: encryptSecret(json.access_token),
          tokenExpiresAt: new Date(now.getTime() + nextExpiresIn * 1000),
          lastError: null,
          updatedAt: now,
        })
        .where(eq(instagramConnections.id, conn.id));

      refreshed += 1;
    } catch (error) {
      failed += 1;
      const msg = error instanceof Error ? error.message : "Token refresh failed.";
      await db
        .update(instagramConnections)
        .set({ lastError: msg.slice(0, 300), updatedAt: now })
        .where(eq(instagramConnections.id, conn.id));
      logger.warn({ err: error, connectionId: conn.id }, "Instagram token refresh failed");
    }
  }

  if (expiring.length > 0) {
    logger.info(
      { checked: expiring.length, refreshed, failed },
      "Completed Instagram token refresh sweep"
    );
  }

  return { checked: expiring.length, refreshed, failed };
}
