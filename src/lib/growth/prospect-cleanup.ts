import { and, eq, inArray, lte } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import { blocks, profiles, prospectClaims, uploads } from "@/db/schema";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import { logger } from "@/lib/logger";
import { createR2StorageAdapter, isStorageConfigured } from "@/lib/storage/s3";

export interface RecycleExpiredResult {
  recycledCount: number;
  freedSlugs: string[];
}

/**
 * Deletes unclaimed prospect profiles whose 30-day TTL has elapsed,
 * freeing their slugs and removing orphaned uploads while preserving prospect_claims
 * rows as EXPIRED_RECYCLED for admin outreach funnel metrics.
 */
export async function recycleExpiredProspects(
  options: { db?: Database; now?: Date; limit?: number } = {}
): Promise<RecycleExpiredResult> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const limit = options.limit ?? 200;

  const expiredRows = await db
    .select({
      id: prospectClaims.id,
      profileId: prospectClaims.profileId,
      prospectSlug: prospectClaims.prospectSlug,
    })
    .from(prospectClaims)
    .where(
      and(
        inArray(prospectClaims.status, ["CREATED", "PREVIEW_VIEWED"]),
        lte(prospectClaims.expiresAt, now)
      )
    )
    .limit(limit);

  if (expiredRows.length === 0) {
    return { recycledCount: 0, freedSlugs: [] };
  }

  const freedSlugs: string[] = [];
  const r2KeysToDelete: string[] = [];

  for (const row of expiredRows) {
    const deletedKeys = await db.transaction(async (tx) => {
      await tx
        .update(prospectClaims)
        .set({
          status: "EXPIRED_RECYCLED",
          recycledAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(prospectClaims.id, row.id),
            inArray(prospectClaims.status, ["CREATED", "PREVIEW_VIEWED"])
          )
        );

      const keys: string[] = [];
      if (row.profileId) {
        const [profileRow] = await tx
          .select({ avatarUploadId: profiles.avatarUploadId })
          .from(profiles)
          .where(eq(profiles.id, row.profileId))
          .limit(1);

        const blockRows = await tx
          .select({
            thumbnailUploadId: blocks.thumbnailUploadId,
            fileUploadId: blocks.fileUploadId,
          })
          .from(blocks)
          .where(eq(blocks.profileId, row.profileId));

        const uploadIds = Array.from(
          new Set(
            [
              profileRow?.avatarUploadId,
              ...blockRows.map((b) => b.thumbnailUploadId),
              ...blockRows.map((b) => b.fileUploadId),
            ].filter((id): id is string => Boolean(id))
          )
        );

        await tx.delete(profiles).where(eq(profiles.id, row.profileId));

        if (uploadIds.length > 0) {
          const removedUploads = await tx
            .delete(uploads)
            .where(inArray(uploads.id, uploadIds))
            .returning({ r2Key: uploads.r2Key, variants: uploads.variants });
          for (const item of removedUploads) {
            keys.push(item.r2Key);
            for (const variant of Object.values(item.variants ?? {})) {
              if (variant?.r2Key) keys.push(variant.r2Key);
            }
          }
        }
      }
      return keys;
    });

    r2KeysToDelete.push(...deletedKeys);
    freedSlugs.push(row.prospectSlug);
    if (row.profileId) {
      await markProfileDirty({ profileId: row.profileId, slug: row.prospectSlug });
    }
  }

  if (r2KeysToDelete.length > 0 && isStorageConfigured()) {
    const storage = createR2StorageAdapter();
    for (const key of Array.from(new Set(r2KeysToDelete))) {
      await storage.deleteObject(key).catch((err) => {
        logger.warn({ err, key }, "Failed to delete expired prospect R2 object");
      });
    }
  }

  logger.info(
    { recycledCount: freedSlugs.length, deletedR2Objects: r2KeysToDelete.length },
    "Recycled expired unclaimed prospect pages"
  );

  return { recycledCount: freedSlugs.length, freedSlugs };
}
