import { eq } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { uploads, type UploadVariants } from "@/db/schema";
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
      env.UPLOAD_WEBP_QUALITY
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

    await db
      .update(uploads)
      .set({
        width: result.sourceWidth,
        height: result.sourceHeight,
        variants: variantRecords,
        status: "READY",
      })
      .where(eq(uploads.id, uploadId));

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
