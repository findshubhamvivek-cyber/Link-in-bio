import { and, count, desc, eq, gt, inArray, ne } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import {
  adminAuditLog,
  aiEditSessions,
  blocks,
  customDomains,
  espConnections,
  formSubmissions,
  instagramConnections,
  profiles,
  promoGrants,
  prospectClaims,
  qrCodes,
  shortLinks,
  slugRedirects,
  uploads,
  workspaces,
} from "@/db/schema";
import { getProfileLimitForTier } from "@/lib/billing/plans";
import { markDomainDirty, markProfileDirty } from "@/lib/cache/purge-batcher";
import { invalidateCustomDomainCache } from "@/lib/domains/cloudflare-saas";
import {
  ensureProspectPoolWorkspace,
  generateOpaqueToken,
  hashOpaqueToken,
} from "@/lib/growth/prospect-pool";
import { removeBlockSchedulePurgeJobs } from "@/lib/scheduling/schedule-purge";
import { migrateQrDesign } from "@/lib/schemas/growth-tools";
import { pruneInstagramMirroredUploads } from "@/lib/storage/cleanup";
import { hashIpDaily } from "@/lib/trust/crypto";

const MS_PER_DAY = 86_400_000;

export class ClaimReversalError extends Error {
  readonly code: "NOT_FOUND" | "INVALID_STATE" | "PAID_WORKSPACE_BLOCKED" | "BAD_REQUEST";

  constructor(code: ClaimReversalError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export interface ReverseProspectClaimInput {
  claimId: string;
  adminId: string;
  reason: string;
  overridePaidCheck?: boolean;
  issueReplacementLink?: boolean;
  clientIp?: string | null;
  db?: Database;
  now?: Date;
}

export interface ReverseProspectClaimResult {
  reversedClaimId: string;
  profileId: string | null;
  slug: string;
  previousWorkspaceId: string | null;
  previousUserId: string | null;
  revokedPromoGrant: boolean;
  downgradedWorkspaceToLite: boolean;
  detachedDomainsCount: number;
  replacement: {
    claimId: string;
    previewUrl: string;
    claimUrl: string;
    removeUrl: string;
    expiresAt: Date;
  } | null;
}

/**
 * Atomically reverses a CLAIMED prospect back into the prospect pool workspace:
 * - Blocks accidental reversal of paid Dodo workspaces unless `overridePaidCheck` is explicitly true
 * - Disconnects any Instagram OAuth connection & prunes mirrored R2 thumbnails
 * - Transfers only exclusive (unshared) uploads back to prospect pool and strips shared private files
 * - Detaches custom domains, shortlinks, and QR codes bound to the profile/blocks
 * - Purges claimant-era form submissions, restores original prospectSlug, clears slug_redirects,
 *   and removes delayed schedule-purge BullMQ jobs
 * - Deletes the claim's `promo_grants` row and recomputes remaining valid workspace entitlements
 *   (preserving other active promo/coupon grants or active creator trials before reverting to LITE)
 * - Marks the original `prospect_claims` row `REVERSED`, optionally issues a replacement claim link,
 *   and records an immutable `admin_audit_log` entry.
 */
export async function reverseProspectClaim(
  input: ReverseProspectClaimInput
): Promise<ReverseProspectClaimResult> {
  const cleanReason = input.reason.trim();
  if (cleanReason.length < 5) {
    throw new ClaimReversalError(
      "BAD_REQUEST",
      "Provide a detailed audit reason (at least 5 characters) to reverse a claim."
    );
  }

  const env = getEnv();
  const db = input.db ?? getDb();
  const now = input.now ?? new Date();
  const poolWorkspace = await ensureProspectPoolWorkspace(db);

  const txResult = await db.transaction(async (tx) => {
    const [lockedClaim] = await tx
      .select()
      .from(prospectClaims)
      .where(eq(prospectClaims.id, input.claimId))
      .for("update");

    if (!lockedClaim) {
      throw new ClaimReversalError("NOT_FOUND", "Prospect claim record was not found.");
    }

    if (lockedClaim.status !== "CLAIMED") {
      throw new ClaimReversalError(
        "INVALID_STATE",
        `Only CLAIMED prospects can be reversed (current status: ${lockedClaim.status}).`
      );
    }

    let workspaceRow: typeof workspaces.$inferSelect | null = null;
    if (lockedClaim.claimedWorkspaceId) {
      const [ws] = await tx
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, lockedClaim.claimedWorkspaceId))
        .for("update");
      workspaceRow = ws ?? null;
    }

    const isPaidWorkspace = Boolean(
      workspaceRow &&
        (workspaceRow.subscriptionStatus === "ACTIVE" ||
          workspaceRow.subscriptionStatus === "ON_HOLD" ||
          Boolean(workspaceRow.dodoSubscriptionId))
    );

    if (isPaidWorkspace && !input.overridePaidCheck) {
      throw new ClaimReversalError(
        "PAID_WORKSPACE_BLOCKED",
        "Claimant workspace has an active or linked paid Dodo subscription. Cancel/refund billing first or explicitly confirm overridePaidCheck."
      );
    }

    let profileRow: typeof profiles.$inferSelect | null = null;
    const detachedDomains: Array<{ id: string; hostname: string }> = [];
    const scheduledBlockIds: string[] = [];
    const slugsToPurge: string[] = [];
    let restoredSlug = lockedClaim.prospectSlug;

    if (lockedClaim.profileId) {
      const [prof] = await tx
        .select()
        .from(profiles)
        .where(eq(profiles.id, lockedClaim.profileId))
        .for("update");
      profileRow = prof ?? null;

      if (profileRow) {
        slugsToPurge.push(profileRow.slug);
        restoredSlug = profileRow.slug;

        // Remove any Instagram OAuth connection so the old claimant's token stops syncing here
        await tx
          .delete(instagramConnections)
          .where(eq(instagramConnections.profileId, profileRow.id));

        // Remove any profile-scoped ESP connections so future leads on this reversed profile never sync to the old claimant
        await tx
          .delete(espConnections)
          .where(eq(espConnections.profileId, profileRow.id));

        // Remove any profile-scoped AI edit history created by the wrong claimant
        await tx
          .delete(aiEditSessions)
          .where(eq(aiEditSessions.profileId, profileRow.id));

        // Gather blocks to inspect uploads, schedules, and QR bindings
        const profileBlocks = await tx
          .select({
            id: blocks.id,
            thumbnailUploadId: blocks.thumbnailUploadId,
            fileUploadId: blocks.fileUploadId,
            publishAt: blocks.publishAt,
            unpublishAt: blocks.unpublishAt,
          })
          .from(blocks)
          .where(eq(blocks.profileId, profileRow.id));

        for (const b of profileBlocks) {
          if (b.publishAt || b.unpublishAt) {
            scheduledBlockIds.push(b.id);
          }
        }

        const candidateUploadIds = Array.from(
          new Set(
            [
              profileRow.avatarUploadId,
              ...profileBlocks.map((b) => b.thumbnailUploadId),
              ...profileBlocks.map((b) => b.fileUploadId),
            ].filter((id): id is string => Boolean(id))
          )
        );

        // Only move uploads that are NOT still referenced by another profile/block/QR in the claimant's workspace
        if (candidateUploadIds.length > 0) {
          const sharedIds = new Set<string>();
          if (lockedClaim.claimedWorkspaceId) {
            const otherAvatars = await tx
              .select({ id: profiles.avatarUploadId })
              .from(profiles)
              .where(
                and(
                  eq(profiles.workspaceId, lockedClaim.claimedWorkspaceId),
                  ne(profiles.id, profileRow.id),
                  inArray(profiles.avatarUploadId, candidateUploadIds)
                )
              );
            const otherBlocks = await tx
              .select({
                thumb: blocks.thumbnailUploadId,
                file: blocks.fileUploadId,
              })
              .from(blocks)
              .innerJoin(profiles, eq(profiles.id, blocks.profileId))
              .where(
                and(
                  eq(profiles.workspaceId, lockedClaim.claimedWorkspaceId),
                  ne(blocks.profileId, profileRow.id)
                )
              );
            const wsQrs = await tx
              .select({ design: qrCodes.design })
              .from(qrCodes)
              .where(eq(qrCodes.workspaceId, lockedClaim.claimedWorkspaceId));

            for (const row of otherAvatars) if (row.id) sharedIds.add(row.id);
            for (const row of otherBlocks) {
              if (row.thumb && candidateUploadIds.includes(row.thumb)) sharedIds.add(row.thumb);
              if (row.file && candidateUploadIds.includes(row.file)) sharedIds.add(row.file);
            }
            for (const q of wsQrs) {
              const logoId = migrateQrDesign(q.design).logoUploadId;
              if (logoId && candidateUploadIds.includes(logoId)) sharedIds.add(logoId);
            }
          }

          const exclusiveIds = candidateUploadIds.filter((id) => !sharedIds.has(id));
          if (exclusiveIds.length > 0) {
            await tx
              .update(uploads)
              .set({ workspaceId: poolWorkspace.id })
              .where(inArray(uploads.id, exclusiveIds));
          }

          // Never leave cross-workspace private file references attached on the reversed profile
          const sharedList = Array.from(sharedIds);
          if (sharedList.length > 0) {
            await tx
              .update(blocks)
              .set({ fileUploadId: null, updatedAt: now })
              .where(
                and(
                  eq(blocks.profileId, profileRow.id),
                  inArray(blocks.fileUploadId, sharedList)
                )
              );
          }
        }

        // Detach custom domains, shortlinks, and QR codes pointing to this profile or its blocks
        const boundDomains = await tx
          .update(customDomains)
          .set({ profileId: null, updatedAt: now })
          .where(eq(customDomains.profileId, profileRow.id))
          .returning({ id: customDomains.id, hostname: customDomains.hostname });
        detachedDomains.push(...boundDomains);

        await tx
          .update(shortLinks)
          .set({ profileId: null, updatedAt: now })
          .where(eq(shortLinks.profileId, profileRow.id));

        await tx
          .update(qrCodes)
          .set({ profileId: null, blockId: null, updatedAt: now })
          .where(eq(qrCodes.profileId, profileRow.id));

        const blockIds = profileBlocks.map((b) => b.id);
        if (blockIds.length > 0) {
          await tx
            .update(qrCodes)
            .set({ blockId: null, updatedAt: now })
            .where(inArray(qrCodes.blockId, blockIds));
        }

        // Purge form submissions collected during the wrong claimant's ownership so PII does not cross hands
        await tx
          .delete(formSubmissions)
          .where(eq(formSubmissions.profileId, profileRow.id));

        // Clear stale slug redirects created by the wrong claimant & restore original prospectSlug if free
        await tx
          .delete(slugRedirects)
          .where(eq(slugRedirects.profileId, profileRow.id));

        if (profileRow.slug !== lockedClaim.prospectSlug) {
          const [slugTaken] = await tx
            .select({ id: profiles.id })
            .from(profiles)
            .where(
              and(
                eq(profiles.slug, lockedClaim.prospectSlug),
                ne(profiles.id, profileRow.id)
              )
            )
            .limit(1);
          if (!slugTaken) {
            restoredSlug = lockedClaim.prospectSlug;
            slugsToPurge.push(restoredSlug);
            await tx
              .delete(slugRedirects)
              .where(eq(slugRedirects.oldSlug, restoredSlug));
          }
        }

        // Return profile to the private prospect pool (stripping claimant AI wordmark & chat settings)
        await tx
          .update(profiles)
          .set({
            workspaceId: poolWorkspace.id,
            slug: restoredSlug,
            isNoindex: true,
            settings: {
              showShareButton: profileRow.settings?.showShareButton ?? true,
              showReportLink: profileRow.settings?.showReportLink ?? true,
            },
            updatedAt: now,
          })
          .where(eq(profiles.id, profileRow.id));
      }
    }

    // Remove promo grant originated by this claim
    const deletedGrants = await tx
      .delete(promoGrants)
      .where(eq(promoGrants.claimId, lockedClaim.id))
      .returning({ id: promoGrants.id });
    const revokedPromoGrant = deletedGrants.length > 0;

    // Recompute remaining valid entitlements before reverting unsubscribed PROMO workspace to LITE
    let downgradedWorkspaceToLite = false;
    if (
      workspaceRow &&
      revokedPromoGrant &&
      workspaceRow.subscriptionStatus === "PROMO" &&
      !workspaceRow.dodoSubscriptionId
    ) {
      const [remainingGrant] = await tx
        .select()
        .from(promoGrants)
        .where(
          and(
            eq(promoGrants.workspaceId, workspaceRow.id),
            gt(promoGrants.grantedUntil, now)
          )
        )
        .orderBy(desc(promoGrants.grantedUntil))
        .limit(1);

      if (remainingGrant) {
        await tx
          .update(workspaces)
          .set({
            plan: remainingGrant.plan,
            profileLimit: getProfileLimitForTier(remainingGrant.plan),
            subscriptionStatus: "PROMO",
            accessExpiresAt: remainingGrant.grantedUntil,
            updatedAt: now,
          })
          .where(eq(workspaces.id, workspaceRow.id));
      } else {
        const [otherProfilesRow] = await tx
          .select({ total: count() })
          .from(profiles)
          .where(eq(profiles.workspaceId, workspaceRow.id));
        const hasOwnProfiles = Number(otherProfilesRow?.total ?? 0) > 0;

        const organicTrialEndsAt = new Date(
          workspaceRow.createdAt.getTime() + env.TRIAL_DURATION_DAYS * 86_400_000
        );

        if (hasOwnProfiles && organicTrialEndsAt > now) {
          await tx
            .update(workspaces)
            .set({
              plan: "STARTER",
              profileLimit: env.DEFAULT_STARTER_PROFILE_LIMIT,
              subscriptionStatus: "TRIALING",
              accessExpiresAt: organicTrialEndsAt,
              graceEndsAt: null,
              updatedAt: now,
            })
            .where(eq(workspaces.id, workspaceRow.id));
        } else {
          await tx
            .update(workspaces)
            .set({
              plan: "STARTER",
              profileLimit: env.DEFAULT_STARTER_PROFILE_LIMIT,
              subscriptionStatus: "LITE",
              accessExpiresAt: now,
              graceEndsAt: null,
              updatedAt: now,
            })
            .where(eq(workspaces.id, workspaceRow.id));
          downgradedWorkspaceToLite = true;
        }
      }
    }

    // Mark original claim REVERSED
    await tx
      .update(prospectClaims)
      .set({
        status: "REVERSED",
        updatedAt: now,
      })
      .where(eq(prospectClaims.id, lockedClaim.id));

    let replacement: ReverseProspectClaimResult["replacement"] = null;
    if (input.issueReplacementLink && profileRow) {
      const rawClaimToken = generateOpaqueToken();
      const rawPreviewToken = generateOpaqueToken();
      const expiresAt = new Date(now.getTime() + env.PROSPECT_TTL_DAYS * MS_PER_DAY);

      const [newClaim] = await tx
        .insert(prospectClaims)
        .values({
          claimTokenHash: hashOpaqueToken(rawClaimToken),
          previewTokenHash: hashOpaqueToken(rawPreviewToken),
          profileId: profileRow.id,
          prospectSlug: restoredSlug,
          batchTag: lockedClaim.batchTag,
          grantPlan: lockedClaim.grantPlan,
          grantDays: lockedClaim.grantDays,
          sourceUrl: lockedClaim.sourceUrl,
          createdByAdminId: input.adminId,
          status: "CREATED",
          expiresAt,
        })
        .returning({ id: prospectClaims.id });

      const publicOrigin = env.PUBLIC_URL.replace(/\/$/, "");
      const appOrigin = env.APP_URL.replace(/\/$/, "");
      replacement = {
        claimId: newClaim.id,
        previewUrl: `${publicOrigin}/p/${rawPreviewToken}`,
        claimUrl: `${appOrigin}/claim/${rawClaimToken}`,
        removeUrl: `${appOrigin}/claim/${rawClaimToken}/remove`,
        expiresAt,
      };
    }

    await tx.insert(adminAuditLog).values({
      adminId: input.adminId,
      action: "prospect.reverse_claim",
      targetType: "prospect_claim",
      targetId: lockedClaim.id,
      metadata: {
        slug: restoredSlug,
        profileId: profileRow?.id ?? null,
        previousWorkspaceId: lockedClaim.claimedWorkspaceId,
        previousUserId: lockedClaim.claimedByUserId,
        reason: cleanReason,
        overridePaidCheck: Boolean(input.overridePaidCheck),
        revokedPromoGrant,
        downgradedWorkspaceToLite,
        detachedDomainsCount: detachedDomains.length,
        replacementClaimId: replacement?.claimId ?? null,
      },
      ipHash: input.clientIp ? hashIpDaily(input.clientIp, env.BETTER_AUTH_SECRET) : null,
    });

    return {
      reversedClaimId: lockedClaim.id,
      profileId: profileRow?.id ?? null,
      slug: restoredSlug,
      slugsToPurge: Array.from(new Set(slugsToPurge)),
      scheduledBlockIds,
      previousWorkspaceId: lockedClaim.claimedWorkspaceId,
      previousUserId: lockedClaim.claimedByUserId,
      revokedPromoGrant,
      downgradedWorkspaceToLite,
      detachedDomains,
      replacement,
    };
  });

  // Post-commit cleanup: prune mirrored Instagram thumbnails, remove delayed schedule jobs, and purge caches
  if (txResult.profileId && txResult.previousWorkspaceId) {
    await pruneInstagramMirroredUploads({
      db,
      workspaceId: txResult.previousWorkspaceId,
      profileId: txResult.profileId,
      keepR2Keys: [],
    }).catch(() => undefined);
  }
  for (const blockId of txResult.scheduledBlockIds) {
    await removeBlockSchedulePurgeJobs(blockId).catch(() => undefined);
  }
  if (txResult.profileId) {
    for (const s of txResult.slugsToPurge) {
      await markProfileDirty({ profileId: txResult.profileId, slug: s });
    }
  }
  for (const dom of txResult.detachedDomains) {
    await invalidateCustomDomainCache(dom.hostname).catch(() => undefined);
    await markDomainDirty({ domainId: dom.id });
  }

  return {
    reversedClaimId: txResult.reversedClaimId,
    profileId: txResult.profileId,
    slug: txResult.slug,
    previousWorkspaceId: txResult.previousWorkspaceId,
    previousUserId: txResult.previousUserId,
    revokedPromoGrant: txResult.revokedPromoGrant,
    downgradedWorkspaceToLite: txResult.downgradedWorkspaceToLite,
    detachedDomainsCount: txResult.detachedDomains.length,
    replacement: txResult.replacement,
  };
}
