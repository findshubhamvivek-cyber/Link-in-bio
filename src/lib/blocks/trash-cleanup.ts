import { and, isNotNull, lte } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { blocks, formSubmissions } from "@/db/schema";
import { logger } from "@/lib/logger";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Daily worker job: permanently deletes soft-deleted blocks past BLOCK_TRASH_RETENTION_DAYS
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
    .returning({ id: blocks.id });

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
