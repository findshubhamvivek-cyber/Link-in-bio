import { eq, inArray } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import {
  adminAuditLog,
  blocks,
  customDomains,
  profiles,
  promoGrants,
  prospectClaims,
  uploads,
  workspaces,
} from "@/db/schema";
import { markDomainDirty, markProfileDirty } from "@/lib/cache/purge-batcher";
import { invalidateCustomDomainCache } from "@/lib/domains/cloudflare-saas";
import {
  ensureProspectPoolWorkspace,
  generateOpaqueToken,
  hashOpaqueToken,
} from "@/lib/growth/prospect-pool";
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
 * - Transfers profile and referenced uploads back to the prospect pool with `isNoindex = true`
 * - Detaches any custom domains bound to the profile and purges both profile & domain cache tags
 * - Deletes the claim's `promo_grants` row and reverts unsubscribed `PROMO` workspaces to `LITE`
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

    if (lockedClaim.profileId) {
      const [prof] = await tx
        .select()
        .from(profiles)
        .where(eq(profiles.id, lockedClaim.profileId))
        .for("update");
      profileRow = prof ?? null;

      if (profileRow) {
        // Move referenced uploads (avatar, thumbnails, private download files) back to prospect pool
        const profileBlocks = await tx
          .select({
            thumbnailUploadId: blocks.thumbnailUploadId,
            fileUploadId: blocks.fileUploadId,
          })
          .from(blocks)
          .where(eq(blocks.profileId, profileRow.id));

        const uploadIds = Array.from(
          new Set(
            [
              profileRow.avatarUploadId,
              ...profileBlocks.map((b) => b.thumbnailUploadId),
              ...profileBlocks.map((b) => b.fileUploadId),
            ].filter((id): id is string => Boolean(id))
          )
        );

        if (uploadIds.length > 0) {
          await tx
            .update(uploads)
            .set({ workspaceId: poolWorkspace.id })
            .where(inArray(uploads.id, uploadIds));
        }

        // Detach any custom domains pointing to this profile so the claimant's domain stops serving it
        const boundDomains = await tx
          .update(customDomains)
          .set({ profileId: null, updatedAt: now })
          .where(eq(customDomains.profileId, profileRow.id))
          .returning({ id: customDomains.id, hostname: customDomains.hostname });
        detachedDomains.push(...boundDomains);

        // Return profile to the private prospect pool
        await tx
          .update(profiles)
          .set({
            workspaceId: poolWorkspace.id,
            isNoindex: true,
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

    // Revert unsubscribed PROMO workspace back to STARTER / LITE so revoked promo access ends immediately
    let downgradedWorkspaceToLite = false;
    if (
      workspaceRow &&
      revokedPromoGrant &&
      workspaceRow.subscriptionStatus === "PROMO" &&
      !workspaceRow.dodoSubscriptionId
    ) {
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
          prospectSlug: profileRow.slug,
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
      replacement = {
        claimId: newClaim.id,
        previewUrl: `${publicOrigin}/p/${rawPreviewToken}`,
        claimUrl: `${publicOrigin}/claim/${rawClaimToken}`,
        removeUrl: `${publicOrigin}/claim/${rawClaimToken}/remove`,
        expiresAt,
      };
    }

    await tx.insert(adminAuditLog).values({
      adminId: input.adminId,
      action: "prospect.reverse_claim",
      targetType: "prospect_claim",
      targetId: lockedClaim.id,
      metadata: {
        slug: profileRow?.slug ?? lockedClaim.prospectSlug,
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
      slug: profileRow?.slug ?? lockedClaim.prospectSlug,
      previousWorkspaceId: lockedClaim.claimedWorkspaceId,
      previousUserId: lockedClaim.claimedByUserId,
      revokedPromoGrant,
      downgradedWorkspaceToLite,
      detachedDomains,
      replacement,
    };
  });

  // Purge profile + any detached custom domain caches outside the DB transaction
  if (txResult.profileId) {
    await markProfileDirty({ profileId: txResult.profileId, slug: txResult.slug });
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
