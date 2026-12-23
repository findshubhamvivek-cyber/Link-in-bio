import { TRPCError } from "@trpc/server";
import { and, asc, count, eq, max, ne } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { profiles, profileTabs } from "@/db/schema";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import { createTRPCRouter, protectedProcedure } from "../init";
import { assertWorkspaceFullAccess } from "./workspace";

const TAB_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const RESERVED_TAB_SLUGS = new Set(["vcf", "api", "bio", "admin", "dashboard"]);

function normalizeTabSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "");
}

export const tabRouter = createTRPCRouter({
  list: protectedProcedure
    .input(z.object({ profileId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [profile] = await ctx.db
        .select({ id: profiles.id })
        .from(profiles)
        .where(
          and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!profile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      return ctx.db
        .select()
        .from(profileTabs)
        .where(eq(profileTabs.profileId, profile.id))
        .orderBy(asc(profileTabs.orderKey), asc(profileTabs.createdAt));
    }),

  create: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        label: z.string().trim().min(1).max(32),
        slug: z.string().trim().min(1).max(32).optional(),
        isVisible: z.boolean().default(true),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to manage tabs."
      );

      const env = getEnv();
      const [profile] = await ctx.db
        .select({ id: profiles.id, slug: profiles.slug })
        .from(profiles)
        .where(
          and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!profile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      const [existingCount] = await ctx.db
        .select({ total: count() })
        .from(profileTabs)
        .where(eq(profileTabs.profileId, profile.id));

      const currentTotal = Number(existingCount?.total ?? 0);
      if (currentTotal >= env.MAX_TABS_PER_PROFILE) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Profiles can have at most ${env.MAX_TABS_PER_PROFILE} tabs.`,
        });
      }

      const slug = normalizeTabSlug(input.slug ?? input.label);
      if (!slug || !TAB_SLUG_REGEX.test(slug) || RESERVED_TAB_SLUGS.has(slug)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Tab slug must be lowercase letters, numbers, or hyphens and cannot use a reserved name.",
        });
      }

      const [duplicate] = await ctx.db
        .select({ id: profileTabs.id })
        .from(profileTabs)
        .where(and(eq(profileTabs.profileId, profile.id), eq(profileTabs.slug, slug)))
        .limit(1);

      if (duplicate) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `A tab with slug "${slug}" already exists on this profile.`,
        });
      }

      const [maxRow] = await ctx.db
        .select({ maxKey: max(profileTabs.orderKey) })
        .from(profileTabs)
        .where(eq(profileTabs.profileId, profile.id));

      const parsedMax = Number.parseInt(maxRow?.maxKey ?? "0", 10);
      const nextNumeric = Number.isFinite(parsedMax) && parsedMax >= 0 ? parsedMax + 1 : 1;
      const orderKey = String(nextNumeric).padStart(6, "0");

      const [created] = await ctx.db
        .insert(profileTabs)
        .values({
          profileId: profile.id,
          label: input.label,
          slug,
          orderKey,
          isDefault: currentTotal === 0,
          isVisible: input.isVisible,
        })
        .returning();

      await markProfileDirty({ profileId: profile.id, slug: profile.slug });
      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        tabId: z.string().uuid(),
        label: z.string().trim().min(1).max(32).optional(),
        slug: z.string().trim().min(1).max(32).optional(),
        isVisible: z.boolean().optional(),
        isDefault: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to edit tabs."
      );

      const [row] = await ctx.db
        .select({
          tab: profileTabs,
          profileSlug: profiles.slug,
        })
        .from(profileTabs)
        .innerJoin(profiles, eq(profiles.id, profileTabs.profileId))
        .where(
          and(eq(profileTabs.id, input.tabId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Tab not found." });
      }

      let nextSlug = row.tab.slug;
      if (input.slug !== undefined) {
        const normalized = normalizeTabSlug(input.slug);
        if (!normalized || !TAB_SLUG_REGEX.test(normalized) || RESERVED_TAB_SLUGS.has(normalized)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Tab slug must be lowercase letters, numbers, or hyphens and cannot use a reserved name.",
          });
        }
        const [dup] = await ctx.db
          .select({ id: profileTabs.id })
          .from(profileTabs)
          .where(
            and(
              eq(profileTabs.profileId, row.tab.profileId),
              eq(profileTabs.slug, normalized),
              ne(profileTabs.id, row.tab.id)
            )
          )
          .limit(1);
        if (dup) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Another tab already uses slug "${normalized}".`,
          });
        }
        nextSlug = normalized;
      }

      const now = new Date();
      const updated = await ctx.db.transaction(async (tx) => {
        if (input.isDefault) {
          await tx
            .update(profileTabs)
            .set({ isDefault: false, updatedAt: now })
            .where(eq(profileTabs.profileId, row.tab.profileId));
        }

        const [saved] = await tx
          .update(profileTabs)
          .set({
            label: input.label ?? row.tab.label,
            slug: nextSlug,
            isVisible: input.isVisible ?? row.tab.isVisible,
            isDefault: input.isDefault ?? row.tab.isDefault,
            updatedAt: now,
          })
          .where(eq(profileTabs.id, row.tab.id))
          .returning();

        return saved;
      });

      await markProfileDirty({ profileId: row.tab.profileId, slug: row.profileSlug });
      return updated;
    }),

  reorder: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        orderedTabIds: z.array(z.string().uuid()).min(1).max(20),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to reorder tabs."
      );

      const [profile] = await ctx.db
        .select({ id: profiles.id, slug: profiles.slug })
        .from(profiles)
        .where(
          and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!profile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      const uniqueIds = Array.from(new Set(input.orderedTabIds));
      const now = new Date();
      await ctx.db.transaction(async (tx) => {
        for (let idx = 0; idx < uniqueIds.length; idx++) {
          await tx
            .update(profileTabs)
            .set({
              orderKey: String(idx + 1).padStart(6, "0"),
              updatedAt: now,
            })
            .where(
              and(eq(profileTabs.id, uniqueIds[idx]), eq(profileTabs.profileId, profile.id))
            );
        }
      });

      await markProfileDirty({ profileId: profile.id, slug: profile.slug });
      return { reorderedCount: uniqueIds.length };
    }),

  delete: protectedProcedure
    .input(z.object({ tabId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to delete tabs."
      );

      const [row] = await ctx.db
        .select({
          tab: profileTabs,
          profileSlug: profiles.slug,
        })
        .from(profileTabs)
        .innerJoin(profiles, eq(profiles.id, profileTabs.profileId))
        .where(
          and(eq(profileTabs.id, input.tabId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Tab not found." });
      }

      await ctx.db.transaction(async (tx) => {
        await tx.delete(profileTabs).where(eq(profileTabs.id, row.tab.id));

        if (row.tab.isDefault) {
          const [replacement] = await tx
            .select({ id: profileTabs.id })
            .from(profileTabs)
            .where(eq(profileTabs.profileId, row.tab.profileId))
            .orderBy(asc(profileTabs.orderKey), asc(profileTabs.createdAt))
            .limit(1);

          if (replacement) {
            await tx
              .update(profileTabs)
              .set({ isDefault: true, updatedAt: new Date() })
              .where(eq(profileTabs.id, replacement.id));
          }
        }
      });

      await markProfileDirty({ profileId: row.tab.profileId, slug: row.profileSlug });
      return { deletedId: row.tab.id };
    }),
});
