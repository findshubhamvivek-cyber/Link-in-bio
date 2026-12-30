import { and, eq, isNull } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { blocks, profiles } from "@/db/schema";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import { logger } from "@/lib/logger";
import { extractBlockOutboundUrls } from "@/lib/trust/block-urls";
import { queueProfileForSafetyReview } from "@/lib/trust/content-rules";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";
import { isUnsafeVerdict, scanOutboundUrl, type ScanUrlOptions } from "@/lib/trust/web-risk";
import { getLinkScanQueue } from "@/worker/queues";

export async function processLinkScanJob(
  input: { blockId: string; url: string },
  options: ScanUrlOptions & { db?: Database } = {}
) {
  const db = options.db ?? getDb();
  const result = await scanOutboundUrl(input.url, { ...options, db });

  if (isUnsafeVerdict(result.verdict)) {
    const shouldEnforce = await isFeatureEnabled("web_risk_enforce_block", db);
    if (shouldEnforce) {
      const [row] = await db
        .select({
          blockId: blocks.id,
          profileId: profiles.id,
          slug: profiles.slug,
        })
        .from(blocks)
        .innerJoin(profiles, eq(profiles.id, blocks.profileId))
        .where(eq(blocks.id, input.blockId))
        .limit(1);

      await db
        .update(blocks)
        .set({ isHidden: true, updatedAt: new Date() })
        .where(eq(blocks.id, input.blockId));

      if (row) {
        await markProfileDirty({ profileId: row.profileId, slug: row.slug });
        await queueProfileForSafetyReview({
          profileId: row.profileId,
          slug: row.slug,
          reason: "phishing_or_malware",
          details: `Automated Web Risk scan flagged block ${row.blockId} (${result.verdict}: ${result.threatTypes.join(", ") || "unsafe URL"}) and auto-hid the block.`,
          db,
          notifyAdmin: true,
        });
      }

      logger.warn(
        {
          blockId: input.blockId,
          profileId: row?.profileId,
          verdict: result.verdict,
          urlHash: result.urlHash,
        },
        "Disabled block with flagged outbound URL, purged CDN tag, and queued admin review"
      );
    }
  }

  return result;
}

/**
 * Nightly Trust & Safety sweep (Plan v1.0 §4):
 * Enqueues active non-hidden, non-deleted block URLs across FULL and LITE pages
 * onto the `link-scan` BullMQ queue so newly compromised outbound links are caught
 * and auto-disabled with immediate CDN invalidation.
 */
export async function enqueueNightlyBlockRescans(
  options: { db?: Database; limit?: number; enqueueFn?: (job: { blockId: string; url: string }) => Promise<void> } = {}
): Promise<{ blocksChecked: number; jobsEnqueued: number }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const limit = options.limit ?? env.BLOCK_RESCAN_BATCH_SIZE;

  const activeBlocks = await db
    .select({
      id: blocks.id,
      type: blocks.type,
      url: blocks.url,
      data: blocks.data,
    })
    .from(blocks)
    .where(and(eq(blocks.isHidden, false), isNull(blocks.deletedAt)))
    .orderBy(blocks.updatedAt)
    .limit(limit);

  let jobsEnqueued = 0;
  const enqueue =
    options.enqueueFn ??
    (async (job: { blockId: string; url: string }) => {
      const queue = getLinkScanQueue();
      await queue.add("rescan-block-url", job, {
        jobId: `link-scan-${job.blockId}-${Buffer.from(job.url).toString("base64url").slice(0, 32)}`,
      });
    });

  for (const block of activeBlocks) {
    const urls = extractBlockOutboundUrls(block.type, block.url, block.data);
    for (const url of urls) {
      await enqueue({ blockId: block.id, url });
      jobsEnqueued += 1;
    }
  }

  logger.info(
    { blocksChecked: activeBlocks.length, jobsEnqueued },
    "Enqueued nightly block outbound URL Web Risk rescans"
  );

  return { blocksChecked: activeBlocks.length, jobsEnqueued };
}
