import { eq, inArray } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { blocks, profiles, uploads, type UploadVariants } from "@/db/schema";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import { logger } from "@/lib/logger";
import { createR2StorageAdapter, type ObjectStorageAdapter } from "@/lib/storage/s3";
import { generateWebpVariants } from "@/lib/storage/variants";

export async function processUploadedImage(
  uploadId: string,
  options: { db?: Database; storage?: ObjectStorageAdapter } = {}
): Promise<UploadVariants> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const storage = options.storage ?? createR2StorageAdapter();

  const [upload] = await db
    .select()
    .from(uploads)
    .where(eq(uploads.id, uploadId))
    .limit(1);

  if (!upload) {
    throw new Error(`Upload not found: ${uploadId}`);
  }

  try {
    const sourceBuffer = await storage.getObjectBuffer(upload.r2Key);
    const result = await generateWebpVariants(
      sourceBuffer,
      env.UPLOAD_VARIANT_WIDTHS,
      env.UPLOAD_WEBP_QUALITY,
      env.UPLOAD_MAX_INPUT_PIXELS
    );

    const keyDir = upload.r2Key.slice(0, upload.r2Key.lastIndexOf("/"));
    const variantRecords: UploadVariants = {};

    for (const variant of result.variants) {
      const variantKey = `${keyDir}/${variant.name}.webp`;
      const publicUrl = await storage.putObjectBuffer(variantKey, variant.buffer, variant.mime);
      variantRecords[variant.name] = {
        r2Key: variantKey,
        publicUrl,
        width: variant.width,
        height: variant.height,
        size: variant.size,
        mime: variant.mime,
      };
    }

    // Point publicUrl to the largest EXIF-stripped WebP variant and delete raw EXIF-bearing original
    const primaryVariant =
      variantRecords.lg ?? variantRecords.md ?? variantRecords.sm ?? Object.values(variantRecords)[0];
    const nextPublicUrl = primaryVariant?.publicUrl ?? upload.publicUrl;

    await db
      .update(uploads)
      .set({
        width: result.sourceWidth,
        height: result.sourceHeight,
        variants: variantRecords,
        publicUrl: nextPublicUrl,
        status: "READY",
      })
      .where(eq(uploads.id, uploadId));

    if (primaryVariant && primaryVariant.r2Key !== upload.r2Key) {
      await storage.deleteObject(upload.r2Key).catch((err) => {
        logger.warn(
          { err, uploadId, originalKey: upload.r2Key },
          "Could not delete raw EXIF-bearing original object after WebP generation"
        );
      });
    }

    // Invalidate Cloudflare edge cache for any profile referencing this upload as avatar or block thumbnail
    const [avatarProfiles, blockRefs] = await Promise.all([
      db
        .select({ id: profiles.id, slug: profiles.slug })
        .from(profiles)
        .where(eq(profiles.avatarUploadId, uploadId)),
      db
        .select({ profileId: blocks.profileId })
        .from(blocks)
        .where(eq(blocks.thumbnailUploadId, uploadId)),
    ]);

    const extraProfileIds = Array.from(
      new Set(
        blockRefs
          .map((b) => b.profileId)
          .filter((pid) => !avatarProfiles.some((p) => p.id === pid))
      )
    );
    const blockProfiles =
      extraProfileIds.length > 0
        ? await db
            .select({ id: profiles.id, slug: profiles.slug })
            .from(profiles)
            .where(inArray(profiles.id, extraProfileIds))
        : [];

    const allReferencingProfiles = [...avatarProfiles, ...blockProfiles];
    for (const profile of allReferencingProfiles) {
      await markProfileDirty({ profileId: profile.id, slug: profile.slug });
    }

    return variantRecords;
  } catch (error) {
    logger.error({ err: error, uploadId }, "Image variant processing failed");
    await db
      .update(uploads)
      .set({ status: "FAILED" })
      .where(eq(uploads.id, uploadId));
    throw error;
  }
}
