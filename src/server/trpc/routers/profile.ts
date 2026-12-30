import { TRPCError } from "@trpc/server";
import { and, asc, count, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import type { Database } from "@/db";
import {
  blocks,
  customDomains,
  profiles,
  profileTabs,
  qrCodes,
  slugRedirects,
  templates,
  uploads,
  workspaces,
} from "@/db/schema";
import { markDomainDirty, markProfileDirty } from "@/lib/cache/purge-batcher";
import { invalidateCustomDomainCache } from "@/lib/domains/cloudflare-saas";
import { getThemePresetById, getThemePresets } from "@/lib/renderer/presets";
import {
  createDefaultTheme,
  migrateBlockData,
  migrateTheme,
  migrateVcardConfig,
  profileSettingsSchema,
  sanitizeGateForClient,
  seoConfigSchema,
  themeSchemaV1,
  trackingPixelsSchema,
  vcardConfigSchema,
} from "@/lib/schemas/bio";
import {
  removeBlockSchedulePurgeJobs,
  syncBlockSchedulePurgeJobs,
} from "@/lib/scheduling/schedule-purge";
import {
  cleanupUnreferencedUploads,
  pruneInstagramMirroredUploads,
} from "@/lib/storage/cleanup";
import { extractVcardTexts, isHttpUrl } from "@/lib/trust/block-urls";
import {
  evaluateContentRules,
  queueProfileForSafetyReview,
} from "@/lib/trust/content-rules";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";
import { checkSlugAvailability, matchesSlugWatchlist } from "@/lib/trust/slug";
import { isUnsafeVerdict, scanOutboundUrl } from "@/lib/trust/web-risk";
import { createTRPCRouter, protectedProcedure } from "../init";
import { assertWorkspaceFullAccess, isWorkspaceFullAccess } from "./workspace";

const MS_PER_DAY = 86_400_000;

function resolveUploadUrl(
  upload:
    | {
        publicUrl: string;
        variants: Record<string, { publicUrl: string }>;
        status?: string;
      }
    | null,
  preferredVariant: "sm" | "md" = "sm"
): string | null {
  if (!upload || upload.status === "FAILED") return null;
  return (
    upload.variants?.[preferredVariant]?.publicUrl ??
    upload.variants?.sm?.publicUrl ??
    upload.publicUrl ??
    null
  );
}

async function scanProfileUrlsAndContent(
  db: Database,
  input: {
    urls?: Array<string | null | undefined>;
    texts?: Array<string | null | undefined>;
  }
) {
  const httpUrls = Array.from(
    new Set((input.urls ?? []).filter((value): value is string => isHttpUrl(value)))
  );
  if (httpUrls.length > 0) {
    const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", db);
    for (const candidateUrl of httpUrls) {
      const scan = await scanOutboundUrl(candidateUrl, { db });
      if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `This URL was flagged as unsafe (${scan.verdict}) and cannot be saved.`,
        });
      }
    }
  }
  return evaluateContentRules({ urls: httpUrls, texts: input.texts });
}

export const profileRouter = createTRPCRouter({
  presets: protectedProcedure.query(() => getThemePresets()),

  list: protectedProcedure.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        profile: profiles,
        avatar: uploads,
      })
      .from(profiles)
      .leftJoin(uploads, eq(uploads.id, profiles.avatarUploadId))
      .where(eq(profiles.workspaceId, ctx.workspace.id))
      .orderBy(asc(profiles.createdAt));

    return rows.map(({ profile, avatar }) => ({
      ...profile,
      avatarUrl: resolveUploadUrl(avatar, "sm"),
      theme: migrateTheme(profile.theme),
    }));
  }),

  byId: protectedProcedure
    .input(z.object({ profileId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [row] = await ctx.db
        .select({
          profile: profiles,
          avatar: uploads,
        })
        .from(profiles)
        .leftJoin(uploads, eq(uploads.id, profiles.avatarUploadId))
        .where(
          and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      const [profileBlocks, tabsRows, trashCountRows] = await Promise.all([
        ctx.db
          .select()
          .from(blocks)
          .where(and(eq(blocks.profileId, row.profile.id), isNull(blocks.deletedAt)))
          .orderBy(asc(blocks.orderKey), asc(blocks.createdAt)),
        ctx.db
          .select()
          .from(profileTabs)
          .where(eq(profileTabs.profileId, row.profile.id))
          .orderBy(asc(profileTabs.orderKey), asc(profileTabs.createdAt)),
        ctx.db
          .select({ total: count() })
          .from(blocks)
          .where(and(eq(blocks.profileId, row.profile.id), isNotNull(blocks.deletedAt))),
      ]);

      const thumbIds = Array.from(
        new Set(
          profileBlocks
            .map((b) => b.thumbnailUploadId)
            .filter((id): id is string => Boolean(id))
        )
      );
      const fileIds = Array.from(
        new Set(
          profileBlocks
            .map((b) => b.fileUploadId)
            .filter((id): id is string => Boolean(id))
        )
      );
      const allUploadIds = Array.from(new Set([...thumbIds, ...fileIds]));
      const thumbUrlById = new Map<string, string>();
      const fileMetaById = new Map<
        string,
        { filename: string; size: number; mime: string; status: string }
      >();
      if (allUploadIds.length > 0) {
        const uploadRows = await ctx.db
          .select({
            id: uploads.id,
            publicUrl: uploads.publicUrl,
            variants: uploads.variants,
            isPrivate: uploads.isPrivate,
            originalFilename: uploads.originalFilename,
            size: uploads.size,
            mime: uploads.mime,
            status: uploads.status,
          })
          .from(uploads)
          .where(inArray(uploads.id, allUploadIds));
        for (const item of uploadRows) {
          if (item.status === "FAILED") continue;
          if (item.isPrivate) {
            fileMetaById.set(item.id, {
              filename: item.originalFilename ?? "download",
              size: item.size,
              mime: item.mime,
              status: item.status,
            });
          } else {
            const url = resolveUploadUrl(item, "md");
            if (url) thumbUrlById.set(item.id, url);
          }
        }
      }

      return {
        ...row.profile,
        avatarUrl: resolveUploadUrl(row.avatar, "sm"),
        theme: migrateTheme(row.profile.theme),
        vcardConfig: migrateVcardConfig(row.profile.vcardConfig),
        tabs: tabsRows,
        trashCount: Number(trashCountRows[0]?.total ?? 0),
        blocks: profileBlocks.map((block) => {
          const { gateConfig, ...restBlock } = block;
          return {
            ...restBlock,
            gate: sanitizeGateForClient(gateConfig),
            thumbnailUrl: block.thumbnailUploadId
              ? (thumbUrlById.get(block.thumbnailUploadId) ?? null)
              : null,
            fileMeta: block.fileUploadId
              ? (fileMetaById.get(block.fileUploadId) ?? null)
              : null,
            data: migrateBlockData(block.type, block.data),
          };
        }),
      };
    }),

  checkSlug: protectedProcedure
    .input(
      z.object({
        slug: z.string().min(1).max(80),
        excludeProfileId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return checkSlugAvailability(input.slug, {
        excludeProfileId: input.excludeProfileId,
        db: ctx.db,
      });
    }),

  create: protectedProcedure
    .input(
      z.object({
        slug: z.string().min(2).max(80),
        displayName: z.string().trim().min(1).max(80),
        bio: z.string().trim().max(300).default(""),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to create new profiles."
      );

      const contentEval = await scanProfileUrlsAndContent(ctx.db, {
        texts: [input.displayName, input.bio],
      });

      const isNoindex =
        ctx.workspace.subscriptionStatus === "PROSPECT" || !ctx.user.emailVerified;

      const created = await ctx.db.transaction(async (tx) => {
        // Lock workspace row so concurrent creates cannot bypass profileLimit
        const [lockedWorkspace] = await tx
          .select({ id: workspaces.id, profileLimit: workspaces.profileLimit })
          .from(workspaces)
          .where(eq(workspaces.id, ctx.workspace.id))
          .for("update");

        const [countRow] = await tx
          .select({ total: count() })
          .from(profiles)
          .where(eq(profiles.workspaceId, ctx.workspace.id));

        const limit = lockedWorkspace?.profileLimit ?? ctx.workspace.profileLimit;
        if (Number(countRow?.total ?? 0) >= limit) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: `Your plan allows up to ${limit} profile(s). Upgrade to add more.`,
          });
        }

        const availability = await checkSlugAvailability(input.slug, { db: tx });
        if (!availability.valid) {
          throw new TRPCError({
            code: availability.code === "TAKEN" ? "CONFLICT" : "BAD_REQUEST",
            message: availability.message,
          });
        }

        const [inserted] = await tx
          .insert(profiles)
          .values({
            workspaceId: ctx.workspace.id,
            slug: availability.normalized,
            displayName: input.displayName,
            bio: input.bio,
            theme: createDefaultTheme(),
            isNoindex,
          })
          .returning();

        return inserted;
      });

      const watchlistHit = matchesSlugWatchlist(created.slug);
      if (watchlistHit) {
        await queueProfileForSafetyReview({
          profileId: created.id,
          slug: created.slug,
          reason: "brand_watchlist_review",
          details: `Handle "@${created.slug}" matched ${watchlistHit.category} watch-list entry "${watchlistHit.pattern}".`,
          db: ctx.db,
          notifyAdmin: true,
        });
      }
      if (contentEval.flagged) {
        await queueProfileForSafetyReview({
          profileId: created.id,
          slug: created.slug,
          reason: "automated_content_rule",
          details: contentEval.reasons.join("; "),
          db: ctx.db,
          notifyAdmin: true,
        });
      }

      await markProfileDirty({ profileId: created.id, slug: created.slug });
      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        slug: z.string().min(2).max(80).optional(),
        displayName: z.string().trim().min(1).max(80).optional(),
        bio: z.string().trim().max(300).optional(),
        avatarUploadId: z.string().uuid().nullable().optional(),
        theme: themeSchemaV1.optional(),
        seo: seoConfigSchema.optional(),
        settings: profileSettingsSchema.optional(),
        vcardConfig: vcardConfigSchema.optional(),
        trackingPixels: trackingPixelsSchema.optional(),
        liteLinkIds: z.array(z.string().uuid()).max(20).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const env = getEnv();
      const isFull = isWorkspaceFullAccess(ctx.workspace);

      if (!isFull) {
        const attemptingDisallowedEdit =
          input.slug !== undefined ||
          input.displayName !== undefined ||
          input.bio !== undefined ||
          input.avatarUploadId !== undefined ||
          input.theme !== undefined ||
          input.seo !== undefined ||
          input.settings !== undefined ||
          input.vcardConfig !== undefined ||
          input.trackingPixels !== undefined;

        if (attemptingDisallowedEdit || input.liteLinkIds === undefined) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Your workspace is in Lite mode. You can select up to 5 featured Lite links, or reactivate to edit your profile and theme.",
          });
        }
      }

      if (input.liteLinkIds && input.liteLinkIds.length > env.LITE_MAX_LINKS) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `You can choose at most ${env.LITE_MAX_LINKS} featured Lite links.`,
        });
      }

      const [existing] = await ctx.db
        .select()
        .from(profiles)
        .where(
          and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      if (
        input.trackingPixels &&
        (input.trackingPixels.metaPixelId || input.trackingPixels.gaMeasurementId) &&
        ctx.workspace.plan !== "PRO"
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Tracking pixels (Meta Pixel & GA4) require a Pro plan.",
        });
      }

      if (input.avatarUploadId) {
        const [ownedUpload] = await ctx.db
          .select({ id: uploads.id })
          .from(uploads)
          .where(
            and(
              eq(uploads.id, input.avatarUploadId),
              eq(uploads.workspaceId, ctx.workspace.id),
              eq(uploads.isPrivate, false)
            )
          )
          .limit(1);

        if (!ownedUpload) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Public avatar upload does not belong to this workspace.",
          });
        }
      }

      const contentEval = await scanProfileUrlsAndContent(ctx.db, {
        urls: [
          input.theme?.backgroundMode === "image" ? input.theme.backgroundValue : null,
          input.theme?.bannerImageUrl,
          input.seo?.ogImageUrl,
          input.vcardConfig?.website,
        ],
        texts: [
          input.displayName ?? existing.displayName,
          input.bio ?? existing.bio,
          input.seo?.title,
          input.seo?.description,
          ...extractVcardTexts(input.vcardConfig ?? existing.vcardConfig),
        ],
      });

      let nextSlug = existing.slug;
      let slugChanged = false;

      if (input.slug !== undefined) {
        const availability = await checkSlugAvailability(input.slug, {
          excludeProfileId: existing.id,
          db: ctx.db,
        });
        if (!availability.valid) {
          throw new TRPCError({
            code: availability.code === "TAKEN" ? "CONFLICT" : "BAD_REQUEST",
            message: availability.message,
          });
        }
        if (availability.normalized !== existing.slug.toLowerCase()) {
          nextSlug = availability.normalized;
          slugChanged = true;
        }
      }

      const now = new Date();
      // Mandatory Report link per Plan v1.0 §4 — cannot be disabled by creators.
      // Preserve AI wordmark & Visitor Chat fields (managed exclusively via sanitized ai.* procedures).
      const nextSettings = {
        ...existing.settings,
        ...(input.settings !== undefined
          ? { showShareButton: input.settings.showShareButton }
          : {}),
        showReportLink: true,
      };

      const updated = await ctx.db.transaction(async (tx) => {
        if (slugChanged) {
          // Clear any old redirect pointing away from the newly reclaimed slug (prevents A -> B -> A self-redirect)
          await tx
            .delete(slugRedirects)
            .where(eq(slugRedirects.oldSlug, nextSlug));

          const expiresAt = new Date(now.getTime() + env.SLUG_REDIRECT_TTL_DAYS * MS_PER_DAY);
          await tx
            .insert(slugRedirects)
            .values({
              oldSlug: existing.slug.toLowerCase(),
              profileId: existing.id,
              expiresAt,
            })
            .onConflictDoUpdate({
              target: slugRedirects.oldSlug,
              set: {
                profileId: existing.id,
                expiresAt,
              },
            });

          // Keep PROFILE-target QR codes synced with the renamed profile slug
          const nextProfileUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(nextSlug)}`;
          await tx
            .update(qrCodes)
            .set({
              destinationUrl: nextProfileUrl,
              updatedAt: now,
            })
            .where(
              and(
                eq(qrCodes.workspaceId, ctx.workspace.id),
                eq(qrCodes.targetType, "PROFILE"),
                eq(qrCodes.profileId, existing.id)
              )
            );
        }

        const [row] = await tx
          .update(profiles)
          .set({
            slug: nextSlug,
            displayName: input.displayName ?? existing.displayName,
            bio: input.bio ?? existing.bio,
            avatarUploadId:
              input.avatarUploadId !== undefined
                ? input.avatarUploadId
                : existing.avatarUploadId,
            theme: input.theme ?? existing.theme,
            seo: input.seo ?? existing.seo,
            settings: nextSettings,
            vcardConfig: input.vcardConfig ?? existing.vcardConfig,
            trackingPixels: input.trackingPixels ?? existing.trackingPixels,
            liteLinkIds: input.liteLinkIds ?? existing.liteLinkIds,
            updatedAt: now,
          })
          .where(eq(profiles.id, existing.id))
          .returning();

        return row;
      });

      if (slugChanged) {
        const watchlistHit = matchesSlugWatchlist(updated.slug);
        if (watchlistHit) {
          await queueProfileForSafetyReview({
            profileId: updated.id,
            slug: updated.slug,
            reason: "brand_watchlist_review",
            details: `Renamed handle "@${updated.slug}" matched ${watchlistHit.category} watch-list entry "${watchlistHit.pattern}".`,
            db: ctx.db,
            notifyAdmin: true,
          });
        }

        const attachedDomains = await ctx.db
          .select({ id: customDomains.id, hostname: customDomains.hostname })
          .from(customDomains)
          .where(eq(customDomains.profileId, updated.id));
        for (const domain of attachedDomains) {
          await invalidateCustomDomainCache(domain.hostname).catch(() => undefined);
          await markDomainDirty({ domainId: domain.id });
        }
      }
      if (contentEval.flagged) {
        await queueProfileForSafetyReview({
          profileId: updated.id,
          slug: updated.slug,
          reason: "automated_content_rule",
          details: contentEval.reasons.join("; "),
          db: ctx.db,
          notifyAdmin: true,
        });
      }

      await markProfileDirty({
        profileId: updated.id,
        slug: updated.slug,
        extraSlugs: slugChanged ? [existing.slug] : [],
      });

      return updated;
    }),

  templates: protectedProcedure.query(async ({ ctx }) => {
    return ctx.db
      .select()
      .from(templates)
      .where(eq(templates.isActive, true))
      .orderBy(asc(templates.name));
  }),

  createFromTemplate: protectedProcedure
    .input(
      z.object({
        templateSlug: z.string().min(1).max(80),
        slug: z.string().min(2).max(80),
        displayName: z.string().trim().min(1).max(80),
        bio: z.string().trim().max(300).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to create profiles from templates."
      );

      const [tpl] = await ctx.db
        .select()
        .from(templates)
        .where(and(eq(templates.slug, input.templateSlug), eq(templates.isActive, true)))
        .limit(1);

      if (!tpl) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Template not found." });
      }

      const contentEval = await scanProfileUrlsAndContent(ctx.db, {
        texts: [input.displayName, input.bio ?? tpl.snapshot.bio],
      });

      const presetTheme = getThemePresetById(tpl.snapshot.themePresetId) ?? createDefaultTheme();
      const isNoindex =
        ctx.workspace.subscriptionStatus === "PROSPECT" || !ctx.user.emailVerified;

      const created = await ctx.db.transaction(async (tx) => {
        const [lockedWorkspace] = await tx
          .select({ id: workspaces.id, profileLimit: workspaces.profileLimit })
          .from(workspaces)
          .where(eq(workspaces.id, ctx.workspace.id))
          .for("update");

        const [countRow] = await tx
          .select({ total: count() })
          .from(profiles)
          .where(eq(profiles.workspaceId, ctx.workspace.id));

        const limit = lockedWorkspace?.profileLimit ?? ctx.workspace.profileLimit;
        if (Number(countRow?.total ?? 0) >= limit) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: `Your plan allows up to ${limit} profile(s). Upgrade to add more.`,
          });
        }

        const availability = await checkSlugAvailability(input.slug, { db: tx });
        if (!availability.valid) {
          throw new TRPCError({
            code: availability.code === "TAKEN" ? "CONFLICT" : "BAD_REQUEST",
            message: availability.message,
          });
        }

        const [profile] = await tx
          .insert(profiles)
          .values({
            workspaceId: ctx.workspace.id,
            slug: availability.normalized,
            displayName: input.displayName,
            bio: input.bio ?? tpl.snapshot.bio,
            theme: presetTheme,
            isNoindex,
          })
          .returning();

        for (let idx = 0; idx < tpl.snapshot.blocks.length; idx++) {
          const block = tpl.snapshot.blocks[idx];
          await tx.insert(blocks).values({
            profileId: profile.id,
            type: block.type,
            layout: block.layout,
            title: block.title,
            url: block.url ?? null,
            data: migrateBlockData(block.type, block.data),
            customStyles: block.customStyles ?? null,
            orderKey: String(idx + 1).padStart(6, "0"),
          });
        }

        return profile;
      });

      const watchlistHit = matchesSlugWatchlist(created.slug);
      if (watchlistHit) {
        await queueProfileForSafetyReview({
          profileId: created.id,
          slug: created.slug,
          reason: "brand_watchlist_review",
          details: `Handle "@${created.slug}" matched ${watchlistHit.category} watch-list entry "${watchlistHit.pattern}".`,
          db: ctx.db,
          notifyAdmin: true,
        });
      }
      if (contentEval.flagged) {
        await queueProfileForSafetyReview({
          profileId: created.id,
          slug: created.slug,
          reason: "automated_content_rule",
          details: contentEval.reasons.join("; "),
          db: ctx.db,
          notifyAdmin: true,
        });
      }

      await markProfileDirty({ profileId: created.id, slug: created.slug });
      return created;
    }),

  duplicate: protectedProcedure
    .input(
      z.object({
        sourceProfileId: z.string().uuid(),
        newSlug: z.string().min(2).max(80),
        newDisplayName: z.string().trim().min(1).max(80).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to duplicate profiles."
      );

      const [source] = await ctx.db
        .select()
        .from(profiles)
        .where(
          and(
            eq(profiles.id, input.sourceProfileId),
            eq(profiles.workspaceId, ctx.workspace.id)
          )
        )
        .limit(1);

      if (!source) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Source profile not found." });
      }

      const [sourceTabs, sourceBlocks] = await Promise.all([
        ctx.db
          .select()
          .from(profileTabs)
          .where(eq(profileTabs.profileId, source.id))
          .orderBy(asc(profileTabs.orderKey), asc(profileTabs.createdAt)),
        ctx.db
          .select()
          .from(blocks)
          .where(and(eq(blocks.profileId, source.id), isNull(blocks.deletedAt)))
          .orderBy(asc(blocks.orderKey), asc(blocks.createdAt)),
      ]);

      const isNoindex =
        ctx.workspace.subscriptionStatus === "PROSPECT" || !ctx.user.emailVerified;

      const duplicated = await ctx.db.transaction(async (tx) => {
        const [lockedWorkspace] = await tx
          .select({ id: workspaces.id, profileLimit: workspaces.profileLimit })
          .from(workspaces)
          .where(eq(workspaces.id, ctx.workspace.id))
          .for("update");

        const [countRow] = await tx
          .select({ total: count() })
          .from(profiles)
          .where(eq(profiles.workspaceId, ctx.workspace.id));

        const limit = lockedWorkspace?.profileLimit ?? ctx.workspace.profileLimit;
        if (Number(countRow?.total ?? 0) >= limit) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: `Your plan allows up to ${limit} profile(s). Upgrade to duplicate this page.`,
          });
        }

        const availability = await checkSlugAvailability(input.newSlug, { db: tx });
        if (!availability.valid) {
          throw new TRPCError({
            code: availability.code === "TAKEN" ? "CONFLICT" : "BAD_REQUEST",
            message: availability.message,
          });
        }

        const safeCopyDisplayName =
          input.newDisplayName ?? `${source.displayName.slice(0, 73).trimEnd()} (Copy)`;

        const [created] = await tx
          .insert(profiles)
          .values({
            workspaceId: ctx.workspace.id,
            slug: availability.normalized,
            displayName: safeCopyDisplayName,
            bio: source.bio,
            avatarUploadId: source.avatarUploadId,
            theme: migrateTheme(source.theme),
            // Clear custom SEO metadata on duplicate so copied page does not collide with source title/description
            seo: {},
            settings: { ...source.settings, showReportLink: true },
            vcardConfig: migrateVcardConfig(source.vcardConfig),
            isNoindex,
          })
          .returning();

        const tabIdMap = new Map<string, string>();
        for (const tab of sourceTabs) {
          const [insertedTab] = await tx
            .insert(profileTabs)
            .values({
              profileId: created.id,
              slug: tab.slug,
              label: tab.label,
              orderKey: tab.orderKey,
              isDefault: tab.isDefault,
              isVisible: tab.isVisible,
            })
            .returning({ id: profileTabs.id });
          tabIdMap.set(tab.id, insertedTab.id);
        }

        // Insert top-level blocks (including folders) first so folder & liteLink UUIDs can be remapped
        const folderIdMap = new Map<string, string>();
        const blockIdMap = new Map<string, string>();
        const duplicatedScheduledBlocks: Array<{
          id: string;
          publishAt: Date | null;
          unpublishAt: Date | null;
          isHidden: boolean;
        }> = [];
        const topLevel = sourceBlocks.filter((b) => !b.parentFolderId);
        const children = sourceBlocks.filter((b) => Boolean(b.parentFolderId));

        for (const item of topLevel) {
          const mappedTabId = item.tabId ? (tabIdMap.get(item.tabId) ?? null) : null;
          const [inserted] = await tx
            .insert(blocks)
            .values({
              profileId: created.id,
              tabId: mappedTabId,
              parentFolderId: null,
              orderKey: item.orderKey,
              type: item.type,
              layout: item.layout,
              title: item.title,
              url: item.url,
              thumbnailUploadId: item.thumbnailUploadId,
              fileUploadId: item.fileUploadId,
              data: migrateBlockData(item.type, item.data),
              customStyles: item.customStyles,
              gateConfig: item.gateConfig,
              publishAt: item.publishAt,
              unpublishAt: item.unpublishAt,
              isHidden: item.isHidden,
            })
            .returning({ id: blocks.id });

          blockIdMap.set(item.id, inserted.id);
          if (item.type === "FOLDER") {
            folderIdMap.set(item.id, inserted.id);
          }
          if (!item.isHidden && (item.publishAt || item.unpublishAt)) {
            duplicatedScheduledBlocks.push({
              id: inserted.id,
              publishAt: item.publishAt,
              unpublishAt: item.unpublishAt,
              isHidden: item.isHidden,
            });
          }
        }

        for (const child of children) {
          const mappedFolderId = child.parentFolderId
            ? (folderIdMap.get(child.parentFolderId) ?? null)
            : null;
          const mappedTabId = child.tabId ? (tabIdMap.get(child.tabId) ?? null) : null;
          const [insertedChild] = await tx
            .insert(blocks)
            .values({
              profileId: created.id,
              tabId: mappedTabId,
              parentFolderId: mappedFolderId,
              orderKey: child.orderKey,
              type: child.type,
              layout: child.layout,
              title: child.title,
              url: child.url,
              thumbnailUploadId: child.thumbnailUploadId,
              fileUploadId: child.fileUploadId,
              data: migrateBlockData(child.type, child.data),
              customStyles: child.customStyles,
              gateConfig: child.gateConfig,
              publishAt: child.publishAt,
              unpublishAt: child.unpublishAt,
              isHidden: child.isHidden,
            })
            .returning({ id: blocks.id });

          blockIdMap.set(child.id, insertedChild.id);
          if (!child.isHidden && (child.publishAt || child.unpublishAt)) {
            duplicatedScheduledBlocks.push({
              id: insertedChild.id,
              publishAt: child.publishAt,
              unpublishAt: child.unpublishAt,
              isHidden: child.isHidden,
            });
          }
        }

        const remappedLiteLinkIds = source.liteLinkIds
          .map((oldId) => blockIdMap.get(oldId))
          .filter((newId): newId is string => Boolean(newId));

        let finalProfile = created;
        if (remappedLiteLinkIds.length > 0) {
          const [withLite] = await tx
            .update(profiles)
            .set({ liteLinkIds: remappedLiteLinkIds })
            .where(eq(profiles.id, created.id))
            .returning();
          if (withLite) {
            finalProfile = withLite;
          }
        }

        return { created: finalProfile, duplicatedScheduledBlocks };
      });

      const watchlistHit = matchesSlugWatchlist(duplicated.created.slug);
      if (watchlistHit) {
        await queueProfileForSafetyReview({
          profileId: duplicated.created.id,
          slug: duplicated.created.slug,
          reason: "brand_watchlist_review",
          details: `Duplicated handle "@${duplicated.created.slug}" matched ${watchlistHit.category} watch-list entry "${watchlistHit.pattern}".`,
          db: ctx.db,
          notifyAdmin: true,
        });
      }

      for (const sched of duplicated.duplicatedScheduledBlocks) {
        await syncBlockSchedulePurgeJobs({
          blockId: sched.id,
          profileId: duplicated.created.id,
          slug: duplicated.created.slug,
          publishAt: sched.publishAt,
          unpublishAt: sched.unpublishAt,
        });
      }

      await markProfileDirty({
        profileId: duplicated.created.id,
        slug: duplicated.created.slug,
      });
      return duplicated.created;
    }),

  delete: protectedProcedure
    .input(z.object({ profileId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to delete profiles."
      );

      const [targetProfile] = await ctx.db
        .select({
          id: profiles.id,
          slug: profiles.slug,
          avatarUploadId: profiles.avatarUploadId,
        })
        .from(profiles)
        .where(
          and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!targetProfile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      const [profileBlockRows, attachedDomains] = await Promise.all([
        ctx.db
          .select({
            id: blocks.id,
            thumbnailUploadId: blocks.thumbnailUploadId,
            fileUploadId: blocks.fileUploadId,
            publishAt: blocks.publishAt,
            unpublishAt: blocks.unpublishAt,
          })
          .from(blocks)
          .where(eq(blocks.profileId, targetProfile.id)),
        ctx.db
          .select({ id: customDomains.id, hostname: customDomains.hostname })
          .from(customDomains)
          .where(eq(customDomains.profileId, targetProfile.id)),
      ]);

      const [deleted] = await ctx.db
        .delete(profiles)
        .where(
          and(eq(profiles.id, targetProfile.id), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .returning({ id: profiles.id, slug: profiles.slug });

      if (!deleted) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      const candidateUploadIds: string[] = [];
      if (targetProfile.avatarUploadId) {
        candidateUploadIds.push(targetProfile.avatarUploadId);
      }
      for (const item of profileBlockRows) {
        if (item.publishAt || item.unpublishAt) {
          await removeBlockSchedulePurgeJobs(item.id);
        }
        if (item.thumbnailUploadId) candidateUploadIds.push(item.thumbnailUploadId);
        if (item.fileUploadId) candidateUploadIds.push(item.fileUploadId);
      }

      for (const domain of attachedDomains) {
        await invalidateCustomDomainCache(domain.hostname).catch(() => undefined);
        await markDomainDirty({ domainId: domain.id });
      }

      await pruneInstagramMirroredUploads({
        db: ctx.db,
        workspaceId: ctx.workspace.id,
        profileId: deleted.id,
        keepR2Keys: [],
      });

      if (candidateUploadIds.length > 0) {
        await cleanupUnreferencedUploads({
          db: ctx.db,
          candidateUploadIds,
        });
      }

      await markProfileDirty({ profileId: deleted.id, slug: deleted.slug });
      return { deletedId: deleted.id };
    }),
});
