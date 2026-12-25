import { TRPCError } from "@trpc/server";
import { asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import {
  coupons,
  featureFlags,
  profiles,
  prospectClaims,
  prospectImportBatches,
  reservedSlugs,
  workspaces,
} from "@/db/schema";
import {
  getPurgeBacklogSize,
  markProfileDirty,
  purgeByHostsOrPrefixes,
} from "@/lib/cache/purge-batcher";
import {
  createBulkProspectImportBatch,
  getBulkImportExportCsv,
  listBulkImportBatches,
} from "@/lib/growth/bulk-prospects";
import { ClaimReversalError, reverseProspectClaim } from "@/lib/growth/claim-reversal";
import { ClaimServiceError, createProspectPage } from "@/lib/growth/claim-service";
import {
  formatCouponsCsv,
  generateCouponBatch,
  listCouponsByBatch,
} from "@/lib/growth/coupons";
import { importProfileFromUrl } from "@/lib/growth/importer";
import { recycleExpiredProspects } from "@/lib/growth/prospect-cleanup";
import { customStylesSchema, validateBlockData, type BlockType } from "@/lib/schemas/bio";
import { writeAdminAuditLog } from "@/lib/trust/audit";
import { invalidateFeatureFlagCache } from "@/lib/trust/feature-flags";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { validateSlugSyntax } from "@/lib/trust/slug";
import { getBulkProspectImportQueue } from "@/worker/queues";
import { adminProcedure, createTRPCRouter } from "../init";

const prospectBlockInputSchema = z.object({
  type: z.enum(["LINK", "SOCIALS", "TEXT", "DIVIDER", "MEDIA", "FOLDER"]),
  layout: z.string().min(1).max(40).default("button"),
  title: z.string().trim().max(160).default(""),
  url: z
    .string()
    .url()
    .refine((v) => v.startsWith("https://") || v.startsWith("http://"))
    .optional()
    .nullable(),
  data: z.unknown(),
  customStyles: customStylesSchema.optional().nullable(),
});

export const adminRouter = createTRPCRouter({
  listFeatureFlags: adminProcedure.query(async ({ ctx }) => {
    return ctx.db.select().from(featureFlags).orderBy(asc(featureFlags.key));
  }),

  setFeatureFlag: adminProcedure
    .input(
      z.object({
        key: z.string().min(2).max(80),
        enabled: z.boolean(),
        description: z.string().max(240).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [updated] = await ctx.db
        .insert(featureFlags)
        .values({
          key: input.key,
          enabled: input.enabled,
          description: input.description ?? "",
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: featureFlags.key,
          set: {
            enabled: input.enabled,
            ...(input.description !== undefined ? { description: input.description } : {}),
            updatedAt: new Date(),
          },
        })
        .returning();

      await invalidateFeatureFlagCache(input.key);
      await writeAdminAuditLog({
        adminId: ctx.user.id,
        action: "feature_flag.set",
        targetType: "feature_flag",
        targetId: input.key,
        metadata: { enabled: input.enabled },
        clientIp: ctx.clientIp,
        db: ctx.db,
      });

      return updated;
    }),

  addReservedSlug: adminProcedure
    .input(
      z.object({
        slug: z.string().min(2).max(40),
        reason: z.string().min(2).max(80).default("brand_protection"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const syntax = validateSlugSyntax(input.slug);
      if (!syntax.valid) {
        throw new TRPCError({ code: "BAD_REQUEST", message: syntax.message });
      }

      const [inserted] = await ctx.db
        .insert(reservedSlugs)
        .values({ slug: syntax.normalized, reason: input.reason })
        .onConflictDoNothing()
        .returning();

      await writeAdminAuditLog({
        adminId: ctx.user.id,
        action: "reserved_slug.add",
        targetType: "reserved_slug",
        targetId: syntax.normalized,
        metadata: { reason: input.reason },
        clientIp: ctx.clientIp,
        db: ctx.db,
      });

      return inserted ?? { slug: syntax.normalized, reason: input.reason };
    }),

  setProfileSuspended: adminProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        suspended: z.boolean(),
        reason: z.string().min(3).max(240),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [updated] = await ctx.db
        .update(profiles)
        .set({ isSuspended: input.suspended, updatedAt: new Date() })
        .where(eq(profiles.id, input.profileId))
        .returning();

      if (!updated) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      await markProfileDirty({ profileId: updated.id, slug: updated.slug });
      await writeAdminAuditLog({
        adminId: ctx.user.id,
        action: input.suspended ? "profile.suspend" : "profile.unsuspend",
        targetType: "profile",
        targetId: updated.id,
        metadata: { slug: updated.slug, reason: input.reason },
        clientIp: ctx.clientIp,
        db: ctx.db,
      });

      return updated;
    }),

  purgeBacklog: adminProcedure.query(async () => {
    const pendingTags = await getPurgeBacklogSize();
    return { pendingTags };
  }),

  emergencyPurge: adminProcedure
    .input(
      z.object({
        hosts: z.array(z.string().min(3).max(255)).max(30).optional(),
        prefixes: z.array(z.string().min(3).max(255)).max(30).optional(),
        reason: z.string().min(3).max(240),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await purgeByHostsOrPrefixes({
        hosts: input.hosts,
        prefixes: input.prefixes,
      });

      await writeAdminAuditLog({
        adminId: ctx.user.id,
        action: "cache.emergency_purge",
        targetType: "cloudflare_zone",
        targetId: "cache",
        metadata: {
          hosts: input.hosts ?? [],
          prefixes: input.prefixes ?? [],
          reason: input.reason,
          skipped: Boolean(result.skipped),
        },
        clientIp: ctx.clientIp,
        db: ctx.db,
      });

      return result;
    }),

  // Phase 3: SSRF-hardened Importer & Prospect Seeding
  importProspectUrl: adminProcedure
    .input(z.object({ url: z.string().url().max(500) }))
    .mutation(async ({ ctx, input }) => {
      if (!ctx.skipRateLimit) {
        const env = getEnv();
        const rate = await checkRateLimit({
          namespace: "importer",
          identifier: ctx.user.id,
          limit: env.RATE_LIMIT_IMPORT_MAX,
          windowSeconds: env.RATE_LIMIT_IMPORT_WINDOW_SECONDS,
        });
        if (!rate.allowed) {
          throw new TRPCError({
            code: "TOO_MANY_REQUESTS",
            message: "Importer rate limit reached. Wait a minute before importing more URLs.",
          });
        }
      }

      try {
        return await importProfileFromUrl(input.url);
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Could not import target URL.",
        });
      }
    }),

  createProspect: adminProcedure
    .input(
      z.object({
        slug: z.string().min(2).max(80),
        displayName: z.string().trim().min(1).max(80),
        bio: z.string().trim().max(300).optional(),
        themePresetId: z.string().max(64).optional(),
        templateSlug: z.string().max(80).optional(),
        sourceUrl: z.string().url().max(500).optional().nullable(),
        batchTag: z.string().trim().min(1).max(64).default("default"),
        grantPlan: z.enum(["STARTER", "PRO"]).default("PRO"),
        grantDays: z.number().int().min(7).max(365).optional(),
        blocks: z.array(prospectBlockInputSchema).max(30).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const validatedBlocks = input.blocks?.map((b) => ({
          type: b.type as BlockType,
          layout: b.layout,
          title: b.title,
          url: b.url ?? null,
          data: validateBlockData(b.type as BlockType, b.data),
          customStyles: b.customStyles ?? null,
        }));

        const created = await createProspectPage({
          adminId: ctx.user.id,
          slug: input.slug,
          displayName: input.displayName,
          bio: input.bio,
          themePresetId: input.themePresetId,
          templateSlug: input.templateSlug,
          blocksInput: validatedBlocks,
          sourceUrl: input.sourceUrl,
          batchTag: input.batchTag,
          grantPlan: input.grantPlan,
          grantDays: input.grantDays,
          db: ctx.db,
        });

        await writeAdminAuditLog({
          adminId: ctx.user.id,
          action: "prospect.create",
          targetType: "prospect_claim",
          targetId: created.claimId,
          metadata: {
            slug: created.slug,
            batchTag: created.batchTag,
            grantPlan: created.grantPlan,
            grantDays: created.grantDays,
            sourceUrl: input.sourceUrl ?? null,
          },
          clientIp: ctx.clientIp,
          db: ctx.db,
        });

        return created;
      } catch (error) {
        if (error instanceof ClaimServiceError) {
          throw new TRPCError({
            code: error.code === "OPTED_OUT" || error.code === "SLUG_UNAVAILABLE"
              ? "CONFLICT"
              : "BAD_REQUEST",
            message: error.message,
          });
        }
        throw error;
      }
    }),

  listProspects: adminProcedure
    .input(
      z
        .object({
          batchTag: z.string().max(64).optional(),
          limit: z.number().int().min(1).max(500).default(200),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const batchTag = input?.batchTag?.trim();
      const limit = input?.limit ?? 200;

      const baseQuery = ctx.db
        .select({
          claim: prospectClaims,
          workspaceStatus: workspaces.subscriptionStatus,
          profileDisplayName: profiles.displayName,
        })
        .from(prospectClaims)
        .leftJoin(workspaces, eq(workspaces.id, prospectClaims.claimedWorkspaceId))
        .leftJoin(profiles, eq(profiles.id, prospectClaims.profileId));

      const rows = batchTag
        ? await baseQuery
            .where(eq(prospectClaims.batchTag, batchTag))
            .orderBy(desc(prospectClaims.createdAt))
            .limit(limit)
        : await baseQuery.orderBy(desc(prospectClaims.createdAt)).limit(limit);

      // Compute §3.7 outreach funnel counts
      const funnel = {
        total: rows.length,
        created: 0,
        previewViewed: 0,
        claimed: 0,
        convertedToPaid: 0,
        lite: 0,
        optedOut: 0,
        expiredRecycled: 0,
        reversed: 0,
        claimRatePercent: 0,
      };

      const batchSet = new Set<string>();
      for (const row of rows) {
        batchSet.add(row.claim.batchTag);
        if (row.claim.status === "CREATED") funnel.created += 1;
        if (row.claim.status === "PREVIEW_VIEWED") funnel.previewViewed += 1;
        if (row.claim.status === "CLAIMED") {
          funnel.claimed += 1;
          if (row.workspaceStatus === "ACTIVE") funnel.convertedToPaid += 1;
          if (row.workspaceStatus === "LITE") funnel.lite += 1;
        }
        if (row.claim.status === "OPTED_OUT") funnel.optedOut += 1;
        if (row.claim.status === "EXPIRED_RECYCLED") funnel.expiredRecycled += 1;
        if (row.claim.status === "REVERSED") funnel.reversed += 1;
      }
      funnel.claimRatePercent =
        funnel.total > 0 ? Math.round((funnel.claimed / funnel.total) * 1000) / 10 : 0;

      return {
        funnel,
        batchTags: Array.from(batchSet).sort(),
        items: rows.map((row) => ({
          id: row.claim.id,
          prospectSlug: row.claim.prospectSlug,
          displayName: row.profileDisplayName ?? row.claim.prospectSlug,
          batchTag: row.claim.batchTag,
          status: row.claim.status,
          workspaceStatus: row.workspaceStatus ?? null,
          grantPlan: row.claim.grantPlan,
          grantDays: row.claim.grantDays,
          previewViews: row.claim.previewViews,
          sourceUrl: row.claim.sourceUrl,
          claimedAt: row.claim.claimedAt,
          optedOutAt: row.claim.optedOutAt,
          recycledAt: row.claim.recycledAt,
          expiresAt: row.claim.expiresAt,
          createdAt: row.claim.createdAt,
        })),
      };
    }),

  recycleExpiredProspects: adminProcedure.mutation(async ({ ctx }) => {
    const result = await recycleExpiredProspects({ db: ctx.db });
    await writeAdminAuditLog({
      adminId: ctx.user.id,
      action: "prospect.recycle_expired",
      targetType: "prospect_claim",
      targetId: "batch",
      metadata: { recycledCount: result.recycledCount },
      clientIp: ctx.clientIp,
      db: ctx.db,
    });
    return result;
  }),

  // Release v1.1 Phase 4: Bulk CSV Prospect Seeder & Admin Claim Reversal
  startBulkProspectImport: adminProcedure
    .input(
      z.object({
        csvText: z.string().min(5).max(500_000),
        batchTag: z.string().trim().min(1).max(64).default("bulk"),
        grantPlan: z.enum(["STARTER", "PRO"]).default("PRO"),
        grantDays: z.number().int().min(7).max(365).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      let created;
      try {
        created = await createBulkProspectImportBatch({
          adminId: ctx.user.id,
          csvText: input.csvText,
          batchTag: input.batchTag,
          grantPlan: input.grantPlan,
          grantDays: input.grantDays,
          db: ctx.db,
        });
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Invalid CSV upload.",
        });
      }

      const queue = getBulkProspectImportQueue();
      await queue.add(
        "process-bulk-prospect-import",
        {
          batchId: created.batch.id,
          adminId: ctx.user.id,
          rows: created.rows,
        },
        { jobId: `bulk-prospect-${created.batch.id}` }
      );

      await writeAdminAuditLog({
        adminId: ctx.user.id,
        action: "prospect.bulk_import_started",
        targetType: "prospect_import_batch",
        targetId: created.batch.id,
        metadata: {
          batchTag: created.batch.batchTag,
          totalRows: created.batch.totalRows,
          grantPlan: created.batch.grantPlan,
          grantDays: created.batch.grantDays,
        },
        clientIp: ctx.clientIp,
        db: ctx.db,
      });

      return created.batch;
    }),

  listBulkImportBatches: adminProcedure
    .input(z.object({ limit: z.number().int().min(1).max(100).default(20) }).optional())
    .query(async ({ ctx, input }) => {
      const batches = await listBulkImportBatches({
        db: ctx.db,
        limit: input?.limit ?? 20,
      });
      return {
        batches,
        maxRows: getEnv().BULK_PROSPECT_MAX_ROWS,
        exportTtlSeconds: getEnv().BULK_PROSPECT_EXPORT_TTL_SECONDS,
      };
    }),

  getBulkImportBatch: adminProcedure
    .input(z.object({ batchId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [batch] = await ctx.db
        .select()
        .from(prospectImportBatches)
        .where(eq(prospectImportBatches.id, input.batchId))
        .limit(1);

      if (!batch) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Bulk import batch not found." });
      }

      const exportState = await getBulkImportExportCsv(batch.id, {
        batchTag: batch.batchTag,
      });

      return {
        batch,
        csvAvailable: exportState.available,
        csvExpiresInSeconds: exportState.expiresInSeconds ?? null,
      };
    }),

  downloadBulkImportCsv: adminProcedure
    .input(z.object({ batchId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [batch] = await ctx.db
        .select()
        .from(prospectImportBatches)
        .where(eq(prospectImportBatches.id, input.batchId))
        .limit(1);

      if (!batch) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Bulk import batch not found." });
      }

      const exported = await getBulkImportExportCsv(batch.id, {
        batchTag: batch.batchTag,
      });

      if (!exported.available || !exported.csv) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message:
            "The temporary DM-ready CSV download has expired (raw claim links are never persisted in Postgres).",
        });
      }

      await writeAdminAuditLog({
        adminId: ctx.user.id,
        action: "prospect.bulk_import_export_csv",
        targetType: "prospect_import_batch",
        targetId: batch.id,
        metadata: { batchTag: batch.batchTag, createdCount: batch.createdCount },
        clientIp: ctx.clientIp,
        db: ctx.db,
      });

      return {
        filename: exported.filename,
        csv: exported.csv,
        expiresInSeconds: exported.expiresInSeconds ?? null,
      };
    }),

  reverseClaim: adminProcedure
    .input(
      z.object({
        claimId: z.string().uuid(),
        reason: z.string().trim().min(5).max(300),
        overridePaidCheck: z.boolean().default(false),
        issueReplacementLink: z.boolean().default(false),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await reverseProspectClaim({
          claimId: input.claimId,
          adminId: ctx.user.id,
          reason: input.reason,
          overridePaidCheck: input.overridePaidCheck,
          issueReplacementLink: input.issueReplacementLink,
          clientIp: ctx.clientIp,
          db: ctx.db,
        });
      } catch (error) {
        if (error instanceof ClaimReversalError) {
          throw new TRPCError({
            code:
              error.code === "NOT_FOUND"
                ? "NOT_FOUND"
                : error.code === "PAID_WORKSPACE_BLOCKED"
                  ? "PRECONDITION_FAILED"
                  : "BAD_REQUEST",
            message: error.message,
          });
        }
        throw error;
      }
    }),

  // Phase 3: Coupon Batch Studio
  generateCouponBatch: adminProcedure
    .input(
      z.object({
        count: z.number().int().min(1).max(500),
        batchTag: z.string().trim().min(1).max(64),
        planGranted: z.enum(["STARTER", "PRO"]).default("PRO"),
        durationDays: z.number().int().min(7).max(365).optional(),
        maxRedemptions: z.number().int().min(1).max(1000).default(1),
        redeemBy: z.string().datetime().optional().nullable(),
        prefix: z.string().regex(/^[A-Z0-9]{2,8}$/).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const env = getEnv();
      const created = await generateCouponBatch({
        adminId: ctx.user.id,
        count: input.count,
        batchTag: input.batchTag,
        planGranted: input.planGranted,
        durationDays: input.durationDays ?? env.COUPON_DEFAULT_DURATION_DAYS,
        maxRedemptions: input.maxRedemptions,
        redeemBy: input.redeemBy ? new Date(input.redeemBy) : null,
        prefix: input.prefix,
        db: ctx.db,
      });

      await writeAdminAuditLog({
        adminId: ctx.user.id,
        action: "coupon.generate_batch",
        targetType: "coupon_batch",
        targetId: input.batchTag,
        metadata: {
          count: created.length,
          planGranted: input.planGranted,
          durationDays: input.durationDays ?? env.COUPON_DEFAULT_DURATION_DAYS,
        },
        clientIp: ctx.clientIp,
        db: ctx.db,
      });

      return {
        batchTag: input.batchTag,
        createdCount: created.length,
        coupons: created,
        csv: formatCouponsCsv(created),
      };
    }),

  listCoupons: adminProcedure
    .input(z.object({ batchTag: z.string().max(64).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const items = await listCouponsByBatch({
        batchTag: input?.batchTag,
        db: ctx.db,
      });
      const batchTags = Array.from(new Set(items.map((item) => item.batchTag))).sort();
      return { items, batchTags };
    }),

  exportCouponBatchCsv: adminProcedure
    .input(z.object({ batchTag: z.string().max(64).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const items = await listCouponsByBatch({
        batchTag: input?.batchTag,
        limit: 2000,
        db: ctx.db,
      });
      return {
        filename: `${(input?.batchTag?.trim() || "all-coupons").replace(/[^a-zA-Z0-9_-]+/g, "-")}.csv`,
        csv: formatCouponsCsv(items),
        count: items.length,
      };
    }),

  revokeCoupon: adminProcedure
    .input(z.object({ couponId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [updated] = await ctx.db
        .update(coupons)
        .set({ status: "REVOKED", updatedAt: new Date() })
        .where(eq(coupons.id, input.couponId))
        .returning();

      if (!updated) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Coupon not found." });
      }

      await writeAdminAuditLog({
        adminId: ctx.user.id,
        action: "coupon.revoke",
        targetType: "coupon",
        targetId: updated.id,
        metadata: { code: updated.code, batchTag: updated.batchTag },
        clientIp: ctx.clientIp,
        db: ctx.db,
      });

      return updated;
    }),
});
