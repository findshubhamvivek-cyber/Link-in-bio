import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { profiles } from "@/db/schema";
import { getProfileAnalytics } from "@/lib/analytics/pipeline";
import { createTRPCRouter, protectedProcedure } from "../init";
import { isWorkspaceFullAccess } from "./workspace";

export const analyticsRouter = createTRPCRouter({
  overview: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30),
      })
    )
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

      const isLite = !isWorkspaceFullAccess(ctx.workspace);

      return getProfileAnalytics({
        db: ctx.db,
        profileId: profile.id,
        timezone: ctx.user.timezone,
        days: input.days,
        isLite,
      });
    }),
});
