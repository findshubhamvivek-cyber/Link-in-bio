import { TRPCError } from "@trpc/server";
import { asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import {
  abuseReports,
  adminAuditLog,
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
  getBulkImportCsvAvailabilityMap,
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
import {
  blockTypeSchema,
  customStylesSchema,
  validateBlockData,
  type BlockType,
} from "@/lib/schemas/bio";
import { writeAdminAuditLog } from "@/lib/trust/audit";
import { invalidateFeatureFlagCache } from "@/lib/trust/feature-flags";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { validateSlugSyntax } from "@/lib/trust/slug";
import { getBulkProspectImportQueue } from "@/worker/queues";
import { adminProcedure, createTRPCRouter } from "../init";

const prospectBlockInputSchema = z.object({
  type: blockTypeSchema,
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

  listAbuseReports: adminProcedure
    .input(
      z
        .object({
          status: z.enum(["OPEN", "REVIEWED", "ACTIONED", "DISMISSED"]).optional(),
          limit: z.number().int().min(1).max(200).default(100),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const limit = input?.limit ?? 100;
      const statusFilter = input?.status;

      const countRes = await ctx.db.execute(sql`
        SELECT status::text AS status, COUNT(*)::int AS cnt
        FROM abuse_reports
        GROUP BY status
      `);

      const counts = { open: 0, reviewed: 0, actioned: 0, dismissed: 0 };
      for (const row of countRes.rows as Array<{ status: string; cnt: number }>) {
        if (row.status === "OPEN") counts.open = Number(row.cnt);
        if (row.status === "REVIEWED") counts.reviewed = Number(row.cnt);
        if (row.status === "ACTIONED") counts.actioned = Number(row.cnt);
        if (row.status === "DISMISSED") counts.dismissed = Number(row.cnt);
      }

      const baseQuery = ctx.db
        .select({
          report: abuseReports,
          profileSlug: profiles.slug,
          profileDisplayName: profiles.displayName,
          profileIsSuspended: profiles.isSuspended,
        })
        .from(abuseReports)
        .innerJoin(profiles, eq(profiles.id, abuseReports.profileId));

      const rows = statusFilter
        ? await baseQuery
            .where(eq(abuseReports.status, statusFilter))
            .orderBy(desc(abuseReports.createdAt))
            .limit(limit)
        : await baseQuery.orderBy(desc(abuseReports.createdAt)).limit(limit);

      return {
        counts,
        items: rows.map((row) => ({
          id: row.report.id,
          profileId: row.report.profileId,
          profileSlug: row.profileSlug,
          profileDisplayName: row.profileDisplayName,
          profileIsSuspended: row.profileIsSuspended,
          reason: row.report.reason,
          details: row.report.details,
          status: row.report.status,
          createdAt: row.report.createdAt,
        })),
      };
    }),

  updateAbuseReportStatus: adminProcedure
    .input(
      z.object({
        reportId: z.string().uuid(),
        status: z.enum(["OPEN", "REVIEWED", "ACTIONED", "DISMISSED"]),
        suspendProfile: z.boolean().default(false),
        note: z.string().max(240).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [existing] = await ctx.db
        .select({
          report: abuseReports,
          profileId: profiles.id,
          profileSlug: profiles.slug,
        })
        .from(abuseReports)
        .innerJoin(profiles, eq(profiles.id, abuseReports.profileId))
        .where(eq(abuseReports.id, input.reportId))
        .limit(1);

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Abuse report not found." });
      }

      const now = new Date();
      await ctx.db.transaction(async (tx) => {
        await tx
          .update(abuseReports)
          .set({ status: input.status })
          .where(eq(abuseReports.id, existing.report.id));

        if (input.suspendProfile) {
          await tx
            .update(profiles)
            .set({ isSuspended: true, updatedAt: now })
            .where(eq(profiles.id, existing.profileId));
        }
      });

      if (input.suspendProfile) {
        await markProfileDirty({
          profileId: existing.profileId,
          slug: existing.profileSlug,
        });
      }

      await writeAdminAuditLog({
        adminId: ctx.user.id,
        action: input.suspendProfile
          ? "abuse_report.action_and_suspend"
          : "abuse_report.update_status",
        targetType: "abuse_report",
        targetId: existing.report.id,
        metadata: {
          profileId: existing.profileId,
          slug: existing.profileSlug,
          status: input.status,
          suspendProfile: input.suspendProfile,
          note: input.note ?? null,
        },
        clientIp: ctx.clientIp,
        db: ctx.db,
      });

      return {
        id: existing.report.id,
        status: input.status,
        profileId: existing.profileId,
        slug: existing.profileSlug,
        suspendedProfile: input.suspendProfile,
      };
    }),

  listAuditLog: adminProcedure
    .input(z.object({ limit: z.number().int().min(1).max(200).default(50) }).optional())
    .query(async ({ ctx, input }) => {
      return ctx.db
        .select({
          id: adminAuditLog.id,
          action: adminAuditLog.action,
          targetType: adminAuditLog.targetType,
          targetId: adminAuditLog.targetId,
          metadata: adminAuditLog.metadata,
          createdAt: adminAuditLog.createdAt,
        })
        .from(adminAuditLog)
        .orderBy(desc(adminAuditLog.createdAt))
        .limit(input?.limit ?? 50);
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
            code:
              error.code === "OPTED_OUT" || error.code === "SLUG_UNAVAILABLE"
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
      const env = getEnv();
      const batchTag = input?.batchTag?.trim();
      const limit = input?.limit ?? 200;
      const activeThreshold = env.PROSPECT_ACTIVE_VIEWS_THRESHOLD;

      const batchWhereSql = batchTag
        ? sql`WHERE pc.batch_tag = ${batchTag}`
        : sql``;

      const baseQuery = ctx.db
        .select({
          claim: prospectClaims,
          workspaceStatus: workspaces.subscriptionStatus,
          workspaceDodoSubscriptionId: workspaces.dodoSubscriptionId,
          profileDisplayName: profiles.displayName,
        })
        .from(prospectClaims)
        .leftJoin(workspaces, eq(workspaces.id, prospectClaims.claimedWorkspaceId))
        .leftJoin(profiles, eq(profiles.id, prospectClaims.profileId));

      const [rows, distinctBatchesRes, funnelAggRes] = await Promise.all([
        batchTag
          ? baseQuery
              .where(eq(prospectClaims.batchTag, batchTag))
              .orderBy(desc(prospectClaims.createdAt))
              .limit(limit)
          : baseQuery.orderBy(desc(prospectClaims.createdAt)).limit(limit),
        ctx.db.execute(sql`
          SELECT DISTINCT batch_tag
          FROM prospect_claims
          ORDER BY batch_tag ASC
        `),
        ctx.db.execute(sql`
          WITH profile_views AS (
            SELECT profile_id, COALESCE(SUM(count), 0)::bigint AS total_views
            FROM analytics_hourly_rollups
            WHERE event_type = 'VIEW'
            GROUP BY profile_id
          )
          SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE pc.status = 'CREATED')::int AS created,
            COUNT(*) FILTER (
              WHERE pc.preview_views > 0
                 OR pc.status IN ('PREVIEW_VIEWED', 'CLAIMED')
            )::int AS preview_viewed,
            COUNT(*) FILTER (WHERE pc.status = 'CLAIMED')::int AS claimed,
            COUNT(*) FILTER (
              WHERE pc.status = 'CLAIMED'
                AND COALESCE(pv.total_views, 0) > ${activeThreshold}
            )::int AS active,
            COUNT(*) FILTER (
              WHERE pc.status = 'CLAIMED'
                AND w.subscription_status = 'ACTIVE'
            )::int AS converted_to_paid,
            COUNT(*) FILTER (
              WHERE pc.status = 'CLAIMED'
                AND w.subscription_status = 'LITE'
            )::int AS lite,
            COUNT(*) FILTER (WHERE pc.status = 'OPTED_OUT')::int AS opted_out,
            COUNT(*) FILTER (WHERE pc.status = 'EXPIRED_RECYCLED')::int AS expired_recycled,
            COUNT(*) FILTER (WHERE pc.status = 'REVERSED')::int AS reversed
          FROM prospect_claims pc
          LEFT JOIN workspaces w ON w.id = pc.claimed_workspace_id
          LEFT JOIN profile_views pv ON pv.profile_id = pc.profile_id
          ${batchWhereSql}
        `),
      ]);

      const agg = (funnelAggRes.rows[0] ?? {}) as {
        total?: number;
        created?: number;
        preview_viewed?: number;
        claimed?: number;
        active?: number;
        converted_to_paid?: number;
        lite?: number;
        opted_out?: number;
        expired_recycled?: number;
        reversed?: number;
      };

      const total = Number(agg.total ?? 0);
      const claimed = Number(agg.claimed ?? 0);

      // §3.7 outreach funnel counts across ALL matching prospects (unclipped by table limit)
      const funnel = {
        total,
        created: Number(agg.created ?? 0),
        previewViewed: Number(agg.preview_viewed ?? 0),
        claimed,
        active: Number(agg.active ?? 0),
        activeThreshold,
        convertedToPaid: Number(agg.converted_to_paid ?? 0),
        lite: Number(agg.lite ?? 0),
        optedOut: Number(agg.opted_out ?? 0),
        expiredRecycled: Number(agg.expired_recycled ?? 0),
        reversed: Number(agg.reversed ?? 0),
        claimRatePercent: total > 0 ? Math.round((claimed / total) * 1000) / 10 : 0,
      };

      const batchTags = (distinctBatchesRes.rows as Array<{ batch_tag: string }>)
        .map((r) => r.batch_tag)
        .filter(Boolean);

      return {
        funnel,
        batchTags,
        grantBounds: {
          minDays: env.PROSPECT_MIN_GRANT_DAYS,
          maxDays: env.PROSPECT_MAX_GRANT_DAYS,
          defaultDays: env.PROSPECT_DEFAULT_GRANT_DAYS,
        },
        items: rows.map((row) => ({
          id: row.claim.id,
          prospectSlug: row.claim.prospectSlug,
          displayName: row.profileDisplayName ?? row.claim.prospectSlug,
          batchTag: row.claim.batchTag,
          status: row.claim.status,
          workspaceStatus: row.workspaceStatus ?? null,
          hasDodoSubscription: Boolean(row.workspaceDodoSubscriptionId),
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
        csvText: z.string().min(5),
        batchTag: z.string().trim().min(1).max(64).default("bulk"),
        grantPlan: z.enum(["STARTER", "PRO"]).default("PRO"),
        grantDays: z.number().int().positive().optional(),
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
      try {
        await queue.add(
          "process-bulk-prospect-import",
          {
            batchId: created.batch.id,
            adminId: ctx.user.id,
            rows: created.rows,
          },
          { jobId: `bulk-prospect-${created.batch.id}` }
        );
      } catch (enqueueErr) {
        const failedAt = new Date();
        await ctx.db
          .update(prospectImportBatches)
          .set({ status: "FAILED", completedAt: failedAt, updatedAt: failedAt })
          .where(eq(prospectImportBatches.id, created.batch.id))
          .catch(() => undefined);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message:
            enqueueErr instanceof Error
              ? `Could not enqueue bulk import job: ${enqueueErr.message}`
              : "Could not enqueue bulk import job.",
        });
      }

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
      const env = getEnv();
      const batches = await listBulkImportBatches({
        db: ctx.db,
        limit: input?.limit ?? 20,
      });
      const completedIds = batches
        .filter((b) => b.status === "COMPLETED")
        .map((b) => b.id);
      const csvAvailability = await getBulkImportCsvAvailabilityMap(completedIds);

      return {
        batches: batches.map((b) => ({
          ...b,
          csvAvailable: b.status === "COMPLETED" && Boolean(csvAvailability.get(b.id)),
        })),
        maxRows: env.BULK_PROSPECT_MAX_ROWS,
        maxCsvBytes: env.BULK_PROSPECT_MAX_CSV_BYTES,
        maxActiveBatches: env.BULK_PROSPECT_MAX_ACTIVE_BATCHES,
        minGrantDays: env.PROSPECT_MIN_GRANT_DAYS,
        maxGrantDays: env.PROSPECT_MAX_GRANT_DAYS,
        exportTtlSeconds: env.BULK_PROSPECT_EXPORT_TTL_SECONDS,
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
        durationDays: z.number().int().min(1).max(3650).optional(),
        maxRedemptions: z.number().int().min(1).max(1000).default(1),
        redeemBy: z.string().datetime().optional().nullable(),
        prefix: z.string().regex(/^[A-Z0-9]{2,8}$/).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const env = getEnv();
      const effectiveDuration = input.durationDays ?? env.COUPON_DEFAULT_DURATION_DAYS;
      if (
        effectiveDuration < env.COUPON_MIN_DURATION_DAYS ||
        effectiveDuration > env.COUPON_MAX_DURATION_DAYS
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Coupon duration must be between ${env.COUPON_MIN_DURATION_DAYS} and ${env.COUPON_MAX_DURATION_DAYS} days.`,
        });
      }

      const created = await generateCouponBatch({
        adminId: ctx.user.id,
        count: input.count,
        batchTag: input.batchTag,
        planGranted: input.planGranted,
        durationDays: effectiveDuration,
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
          durationDays: effectiveDuration,
          redeemBy: input.redeemBy ?? null,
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
      const [items, distinctBatchesRes] = await Promise.all([
        listCouponsByBatch({
          batchTag: input?.batchTag,
          db: ctx.db,
        }),
        ctx.db.execute(sql`
          SELECT DISTINCT batch_tag
          FROM coupons
          ORDER BY batch_tag ASC
        `),
      ]);
      const batchTags = (distinctBatchesRes.rows as Array<{ batch_tag: string }>)
        .map((r) => r.batch_tag)
        .filter(Boolean);
      return { items, batchTags };
    }),

  exportCouponBatchCsv: adminProcedure
    .input(z.object({ batchTag: z.string().max(64).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const env = getEnv();
      const items = await listCouponsByBatch({
        batchTag: input?.batchTag,
        limit: env.COUPON_EXPORT_MAX_ROWS,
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
