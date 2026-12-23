import { TRPCError } from "@trpc/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { featureFlags, profiles, reservedSlugs } from "@/db/schema";
import {
  getPurgeBacklogSize,
  markProfileDirty,
  purgeByHostsOrPrefixes,
} from "@/lib/cache/purge-batcher";
import { writeAdminAuditLog } from "@/lib/trust/audit";
import { invalidateFeatureFlagCache } from "@/lib/trust/feature-flags";
import { validateSlugSyntax } from "@/lib/trust/slug";
import { adminProcedure, createTRPCRouter } from "../init";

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
});
