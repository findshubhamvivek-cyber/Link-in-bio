import { TRPCError } from "@trpc/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { users, workspaces } from "@/db/schema";
import { recordLiteReferralSignup, sanitizeTimezone } from "@/lib/analytics/pipeline";
import { getAuth } from "@/lib/auth";
import {
  exportUserAccountData,
  restoreSoftDeletedUserAccount,
  softDeleteUserAccount,
} from "@/lib/compliance/hard-delete";
import { createTRPCRouter, protectedProcedure, publicProcedure } from "../init";

export const accountRouter = createTRPCRouter({
  exportData: protectedProcedure.query(async ({ ctx }) => {
    const { bundle, csv } = await exportUserAccountData(ctx.db, ctx.user.id);
    return {
      exportedAt: bundle.exportedAt,
      json: JSON.stringify(bundle, null, 2),
      csv,
    };
  }),

  updateTimezone: protectedProcedure
    .input(
      z.object({
        timezone: z.string().trim().min(1).max(64),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const sanitized = sanitizeTimezone(input.timezone);
      if (sanitized !== input.timezone) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Unsupported IANA timezone identifier.",
        });
      }

      await ctx.db
        .update(users)
        .set({ timezone: sanitized, updatedAt: new Date() })
        .where(eq(users.id, ctx.user.id));

      return { timezone: sanitized };
    }),

  recordReferral: protectedProcedure
    .input(
      z.object({
        slug: z.string().trim().min(2).max(80),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.workspace.referredBySlug) {
        return { recorded: false, referredBySlug: ctx.workspace.referredBySlug };
      }

      const normalized = input.slug.trim().toLowerCase();
      const matchedSlug = await recordLiteReferralSignup(
        ctx.db,
        normalized,
        new Date(),
        ctx.workspace.id
      );
      if (!matchedSlug) {
        return { recorded: false, referredBySlug: null };
      }

      await ctx.db
        .update(workspaces)
        .set({ referredBySlug: matchedSlug, updatedAt: new Date() })
        .where(
          and(eq(workspaces.id, ctx.workspace.id), isNull(workspaces.referredBySlug))
        );

      return { recorded: true, referredBySlug: matchedSlug };
    }),

  requestDeletion: protectedProcedure
    .input(
      z.object({
        confirmationPhrase: z.literal("DELETE MY ACCOUNT"),
      })
    )
    .mutation(async ({ ctx }) => {
      if (ctx.user.role === "ADMIN") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Admin accounts cannot be self-deleted.",
        });
      }

      return softDeleteUserAccount(ctx.db, ctx.user.id);
    }),

  restoreAccount: publicProcedure.mutation(async ({ ctx }) => {
    const sessionUserId =
      ctx.user?.id ??
      (await getAuth().api.getSession({ headers: ctx.headers }))?.user?.id ??
      null;

    if (!sessionUserId) {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Sign in required to restore your account.",
      });
    }

    try {
      return await restoreSoftDeletedUserAccount(ctx.db, sessionUserId);
    } catch (error) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          error instanceof Error ? error.message : "Unable to restore this account.",
      });
    }
  }),
});
