import { TRPCError } from "@trpc/server";
import { and, asc, count, eq, max, ne } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { profiles, profileTabs } from "@/db/schema";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import reservedSlugsData from "../../../../data/reserved-slugs.json";
import { createTRPCRouter, protectedProcedure } from "../init";
import { assertWorkspaceFullAccess } from "./workspace";

const TAB_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const RESERVED_TAB_SLUGS = new Set([
  "vcf",
  ...(reservedSlugsData as Array<{ slug: string }>).map((item) => item.slug.toLowerCase()),
]);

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
      const slug = normalizeTabSlug(input.slug ?? input.label);
      if (!slug || !TAB_SLUG_REGEX.test(slug) || RESERVED_TAB_SLUGS.has(slug)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Tab slug must be lowercase letters, numbers, or hyphens and cannot use a reserved name.",
        });
      }

      const { created, profileSlug, profileId } = await ctx.db.transaction(async (tx) => {
        // Lock parent profile row so concurrent creates cannot exceed MAX_TABS_PER_PROFILE or collide on orderKey
        const [lockedProfile] = await tx
          .select({ id: profiles.id, slug: profiles.slug })
          .from(profiles)
          .where(
            and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
          )
          .for("update");

        if (!lockedProfile) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
        }

        const [existingCount] = await tx
          .select({ total: count() })
          .from(profileTabs)
          .where(eq(profileTabs.profileId, lockedProfile.id));

        const currentTotal = Number(existingCount?.total ?? 0);
        if (currentTotal >= env.MAX_TABS_PER_PROFILE) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Profiles can have at most ${env.MAX_TABS_PER_PROFILE} tabs.`,
          });
        }

        const isFirstDefaultTab = currentTotal === 0;
        if (isFirstDefaultTab && !input.isVisible) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "The first (default) tab on a profile must be visible.",
          });
        }

        const [duplicate] = await tx
          .select({ id: profileTabs.id })
          .from(profileTabs)
          .where(and(eq(profileTabs.profileId, lockedProfile.id), eq(profileTabs.slug, slug)))
          .limit(1);

        if (duplicate) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `A tab with slug "${slug}" already exists on this profile.`,
          });
        }

        const [maxRow] = await tx
          .select({ maxKey: max(profileTabs.orderKey) })
          .from(profileTabs)
          .where(eq(profileTabs.profileId, lockedProfile.id));

        const parsedMax = Number.parseInt(maxRow?.maxKey ?? "0", 10);
        const nextNumeric = Number.isFinite(parsedMax) && parsedMax >= 0 ? parsedMax + 1 : 1;
        const orderKey = String(nextNumeric).padStart(6, "0");

        const [inserted] = await tx
          .insert(profileTabs)
          .values({
            profileId: lockedProfile.id,
            label: input.label,
            slug,
            orderKey,
            isDefault: isFirstDefaultTab,
            isVisible: input.isVisible,
          })
          .returning();

        return {
          created: inserted,
          profileSlug: lockedProfile.slug,
          profileId: lockedProfile.id,
        };
      });

      await markProfileDirty({ profileId, slug: profileSlug });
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

      const { updated, profileId, profileSlug } = await ctx.db.transaction(async (tx) => {
        const [row] = await tx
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

        await tx
          .select({ id: profiles.id })
          .from(profiles)
          .where(eq(profiles.id, row.tab.profileId))
          .for("update");

        let nextSlug = row.tab.slug;
        if (input.slug !== undefined) {
          const normalized = normalizeTabSlug(input.slug);
          if (
            !normalized ||
            !TAB_SLUG_REGEX.test(normalized) ||
            RESERVED_TAB_SLUGS.has(normalized)
          ) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "Tab slug must be lowercase letters, numbers, or hyphens and cannot use a reserved name.",
            });
          }
          const [dup] = await tx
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

        if (input.isDefault === false && row.tab.isDefault) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Choose another visible tab as default rather than unsetting the active default tab.",
          });
        }

        const nextIsDefault = input.isDefault ?? row.tab.isDefault;
        const nextIsVisible = input.isVisible ?? row.tab.isVisible;

        if (nextIsDefault && !nextIsVisible) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "The default tab cannot be hidden. Set another visible tab as default first.",
          });
        }

        const now = new Date();
        if (input.isDefault === true) {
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
            isVisible: nextIsVisible,
            isDefault: nextIsDefault,
            updatedAt: now,
          })
          .where(eq(profileTabs.id, row.tab.id))
          .returning();

        return {
          updated: saved,
          profileId: row.tab.profileId,
          profileSlug: row.profileSlug,
        };
      });

      await markProfileDirty({ profileId, slug: profileSlug });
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

      const uniqueIds = Array.from(new Set(input.orderedTabIds));
      const now = new Date();

      const { reorderedCount, profileSlug } = await ctx.db.transaction(async (tx) => {
        const [profile] = await tx
          .select({ id: profiles.id, slug: profiles.slug })
          .from(profiles)
          .where(
            and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
          )
          .for("update");

        if (!profile) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
        }

        const existingTabs = await tx
          .select({ id: profileTabs.id })
          .from(profileTabs)
          .where(eq(profileTabs.profileId, profile.id))
          .orderBy(asc(profileTabs.orderKey), asc(profileTabs.createdAt));

        const existingSet = new Set(existingTabs.map((t) => t.id));
        const validRequested = uniqueIds.filter((id) => existingSet.has(id));
        const validSet = new Set(validRequested);
        const finalOrder = [
          ...validRequested,
          ...existingTabs.map((t) => t.id).filter((id) => !validSet.has(id)),
        ];

        for (let idx = 0; idx < finalOrder.length; idx++) {
          await tx
            .update(profileTabs)
            .set({
              orderKey: String(idx + 1).padStart(6, "0"),
              updatedAt: now,
            })
            .where(
              and(eq(profileTabs.id, finalOrder[idx]), eq(profileTabs.profileId, profile.id))
            );
        }

        return { reorderedCount: validRequested.length, profileSlug: profile.slug };
      });

      await markProfileDirty({ profileId: input.profileId, slug: profileSlug });
      return { reorderedCount };
    }),

  delete: protectedProcedure
    .input(z.object({ tabId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to delete tabs."
      );

      const { deletedId, profileId, profileSlug } = await ctx.db.transaction(async (tx) => {
        const [row] = await tx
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

        await tx
          .select({ id: profiles.id })
          .from(profiles)
          .where(eq(profiles.id, row.tab.profileId))
          .for("update");

        await tx.delete(profileTabs).where(eq(profileTabs.id, row.tab.id));

        if (row.tab.isDefault) {
          // Prefer a visible tab as the replacement default; if only hidden tabs remain, promote the first one to visible+default
          const [visibleReplacement] = await tx
            .select({ id: profileTabs.id })
            .from(profileTabs)
            .where(
              and(
                eq(profileTabs.profileId, row.tab.profileId),
                eq(profileTabs.isVisible, true)
              )
            )
            .orderBy(asc(profileTabs.orderKey), asc(profileTabs.createdAt))
            .limit(1);

          const [anyReplacement] = visibleReplacement
            ? [visibleReplacement]
            : await tx
                .select({ id: profileTabs.id })
                .from(profileTabs)
                .where(eq(profileTabs.profileId, row.tab.profileId))
                .orderBy(asc(profileTabs.orderKey), asc(profileTabs.createdAt))
                .limit(1);

          if (anyReplacement) {
            await tx
              .update(profileTabs)
              .set({
                isDefault: true,
                isVisible: true,
                updatedAt: new Date(),
              })
              .where(eq(profileTabs.id, anyReplacement.id));
          }
        }

        return {
          deletedId: row.tab.id,
          profileId: row.tab.profileId,
          profileSlug: row.profileSlug,
        };
      });

      await markProfileDirty({ profileId, slug: profileSlug });
      return { deletedId };
    }),
});
