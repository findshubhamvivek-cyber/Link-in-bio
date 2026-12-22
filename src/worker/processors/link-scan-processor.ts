import { eq } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import { blocks } from "@/db/schema";
import { logger } from "@/lib/logger";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";
import { isUnsafeVerdict, scanOutboundUrl, type ScanUrlOptions } from "@/lib/trust/web-risk";

export async function processLinkScanJob(
  input: { blockId: string; url: string },
  options: ScanUrlOptions & { db?: Database } = {}
) {
  const db = options.db ?? getDb();
  const result = await scanOutboundUrl(input.url, { ...options, db });

  if (isUnsafeVerdict(result.verdict)) {
    const shouldEnforce = await isFeatureEnabled("web_risk_enforce_block", db);
    if (shouldEnforce) {
      await db
        .update(blocks)
        .set({ isHidden: true, updatedAt: new Date() })
        .where(eq(blocks.id, input.blockId));

      logger.warn(
        { blockId: input.blockId, verdict: result.verdict, urlHash: result.urlHash },
        "Disabled block with flagged outbound URL"
      );
    }
  }

  return result;
}
