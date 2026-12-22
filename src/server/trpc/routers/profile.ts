import { TRPCError } from "@trpc/server";
import { and, asc, count, eq } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { blocks, profiles, slugRedirects } from "@/db/schema";
import {
  createDefaultTheme,
  migrateBlockData,
  migrateTheme,
  profileSettingsSchema,
  seoConfigSchema,
  themeSchemaV1,
} from "@/lib/schemas/bio";
import { checkSlugAvailability } from "@/lib/trust/slug";
import { createTRPCRouter, protectedProcedure } from "../init";

const MS_PER_DAY = 86_400_000;

export const profileRouter = createTRPCRouter({
  list: protectedProcedure.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select()
      .from(profiles)
      .where(eq(profiles.workspaceId, ctx.workspace.id))
      .orderBy(asc(profiles.createdAt));

    return rows.map((row) => ({
      ...row,
      theme: migrateTheme(row.theme),
    }));
  }),

  byId: protectedProcedure
    .input(z.object({ profileId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [profile] = await ctx.db
        .select()
        .from(profiles)
        .where(
          and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!profile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      const profileBlocks = await ctx.db
        .select()
        .from(blocks)
        .where(eq(blocks.profileId, profile.id))
        .orderBy(asc(blocks.orderKey), asc(blocks.createdAt));

      return {
        ...profile,
        theme: migrateTheme(profile.theme),
        blocks: profileBlocks.map((block) => ({
          ...block,
          data: migrateBlockData(block.type, block.data),
        })),
      };
    }),

  checkSlug: protectedProcedure
    .input(
      z.object({
        slug: z.string().min(1).max(60),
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
        slug: z.string().min(3).max(40),
        displayName: z.string().trim().min(1).max(80),
        bio: z.string().trim().max(300).default(""),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [countRow] = await ctx.db
        .select({ total: count() })
        .from(profiles)
        .where(eq(profiles.workspaceId, ctx.workspace.id));

      if (Number(countRow?.total ?? 0) >= ctx.workspace.profileLimit) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `Your plan allows up to ${ctx.workspace.profileLimit} profile(s). Upgrade to add more.`,
        });
      }

      const availability = await checkSlugAvailability(input.slug, { db: ctx.db });
      if (!availability.valid) {
        throw new TRPCError({
          code: availability.code === "TAKEN" ? "CONFLICT" : "BAD_REQUEST",
          message: availability.message,
        });
      }

      const isNoindex =
        ctx.workspace.subscriptionStatus === "PROSPECT" || !ctx.user.emailVerified;

      const [created] = await ctx.db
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

      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        slug: z.string().min(3).max(40).optional(),
        displayName: z.string().trim().min(1).max(80).optional(),
        bio: z.string().trim().max(300).optional(),
        theme: themeSchemaV1.optional(),
        seo: seoConfigSchema.optional(),
        settings: profileSettingsSchema.optional(),
        liteLinkIds: z.array(z.string().uuid()).max(20).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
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

      const env = getEnv();
      const now = new Date();

      const updated = await ctx.db.transaction(async (tx) => {
        if (slugChanged) {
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
        }

        const [row] = await tx
          .update(profiles)
          .set({
            slug: nextSlug,
            displayName: input.displayName ?? existing.displayName,
            bio: input.bio ?? existing.bio,
            theme: input.theme ?? existing.theme,
            seo: input.seo ?? existing.seo,
            settings: input.settings ?? existing.settings,
            liteLinkIds: input.liteLinkIds ?? existing.liteLinkIds,
            updatedAt: now,
          })
          .where(eq(profiles.id, existing.id))
          .returning();

        return row;
      });

      return updated;
    }),

  delete: protectedProcedure
    .input(z.object({ profileId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [deleted] = await ctx.db
        .delete(profiles)
        .where(
          and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .returning({ id: profiles.id });

      if (!deleted) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      return { deletedId: deleted.id };
    }),
});
