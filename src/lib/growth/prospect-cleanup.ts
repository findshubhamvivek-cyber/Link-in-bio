import { and, eq, inArray, lte } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import { profiles, prospectClaims } from "@/db/schema";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import { logger } from "@/lib/logger";

export interface RecycleExpiredResult {
  recycledCount: number;
  freedSlugs: string[];
}

/**
 * Deletes unclaimed prospect profiles whose 30-day TTL has elapsed,
 * freeing their slugs while preserving prospect_claims rows as EXPIRED_RECYCLED
 * for admin outreach funnel metrics.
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

  for (const row of expiredRows) {
    await db.transaction(async (tx) => {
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

      if (row.profileId) {
        await tx.delete(profiles).where(eq(profiles.id, row.profileId));
      }
    });

    freedSlugs.push(row.prospectSlug);
    if (row.profileId) {
      await markProfileDirty({ profileId: row.profileId, slug: row.prospectSlug });
    }
  }

  logger.info(
    { recycledCount: freedSlugs.length },
    "Recycled expired unclaimed prospect pages"
  );

  return { recycledCount: freedSlugs.length, freedSlugs };
}
