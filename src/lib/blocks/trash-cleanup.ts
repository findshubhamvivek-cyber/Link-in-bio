import { and, isNotNull, lte } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { blocks, formSubmissions } from "@/db/schema";
import { logger } from "@/lib/logger";
import { removeBlockSchedulePurgeJobs } from "@/lib/scheduling/schedule-purge";
import { cleanupUnreferencedUploads } from "@/lib/storage/cleanup";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Daily worker job: permanently deletes soft-deleted blocks past BLOCK_TRASH_RETENTION_DAYS,
 * removes orphaned delayed schedule-purge BullMQ jobs + unreferenced R2 uploads,
 * and purges old form submissions past FORM_SUBMISSION_RETENTION_DAYS (DPDP data minimization).
 */
export async function purgeExpiredTrashedBlocks(
  options: {
    db?: Database;
    now?: Date;
    retentionDays?: number;
    formRetentionDays?: number;
  } = {}
): Promise<{ purgedBlocks: number; purgedSubmissions: number }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const retentionDays = options.retentionDays ?? env.BLOCK_TRASH_RETENTION_DAYS;
  const formRetentionDays = options.formRetentionDays ?? env.FORM_SUBMISSION_RETENTION_DAYS;

  const blockCutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  const deletedBlocks = await db
    .delete(blocks)
    .where(and(isNotNull(blocks.deletedAt), lte(blocks.deletedAt, blockCutoff)))
    .returning({
      id: blocks.id,
      thumbnailUploadId: blocks.thumbnailUploadId,
      fileUploadId: blocks.fileUploadId,
      publishAt: blocks.publishAt,
      unpublishAt: blocks.unpublishAt,
    });

  if (deletedBlocks.length > 0) {
    const candidateUploadIds: string[] = [];
    for (const b of deletedBlocks) {
      if (b.thumbnailUploadId) candidateUploadIds.push(b.thumbnailUploadId);
      if (b.fileUploadId) candidateUploadIds.push(b.fileUploadId);
      if (b.publishAt || b.unpublishAt) {
        await removeBlockSchedulePurgeJobs(b.id).catch(() => undefined);
      }
    }
    if (candidateUploadIds.length > 0) {
      await cleanupUnreferencedUploads({ db, candidateUploadIds }).catch((err) => {
        logger.warn({ err }, "Failed to clean up unreferenced uploads after trash purge");
      });
    }
  }

  const submissionCutoff = new Date(now.getTime() - formRetentionDays * DAY_MS);
  const deletedSubmissions = await db
    .delete(formSubmissions)
    .where(lte(formSubmissions.createdAt, submissionCutoff))
    .returning({ id: formSubmissions.id });

  if (deletedBlocks.length > 0 || deletedSubmissions.length > 0) {
    logger.info(
      {
        purgedBlocks: deletedBlocks.length,
        purgedSubmissions: deletedSubmissions.length,
        retentionDays,
        formRetentionDays,
      },
      "Purged expired trashed blocks and form submissions"
    );
  }

  return {
    purgedBlocks: deletedBlocks.length,
    purgedSubmissions: deletedSubmissions.length,
  };
}
