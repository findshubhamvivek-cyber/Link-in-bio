import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { promoGrants } from "@/db/schema";
import { CouponRedeemError, redeemCouponForWorkspace } from "@/lib/growth/coupons";
import { createTRPCRouter, protectedProcedure } from "../init";

export const couponRouter = createTRPCRouter({
  myGrant: protectedProcedure.query(async ({ ctx }) => {
    const [grant] = await ctx.db
      .select()
      .from(promoGrants)
      .where(eq(promoGrants.workspaceId, ctx.workspace.id))
      .limit(1);
    return grant ?? null;
  }),

  redeem: protectedProcedure
    .input(
      z.object({
        code: z.string().trim().min(4).max(40),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await redeemCouponForWorkspace({
          code: input.code,
          workspaceId: ctx.workspace.id,
          userId: ctx.user.id,
          clientIp: ctx.clientIp,
          skipRateLimit: ctx.skipRateLimit,
          db: ctx.db,
        });
      } catch (error) {
        if (error instanceof CouponRedeemError) {
          throw new TRPCError({
            code:
              error.code === "RATE_LIMITED"
                ? "TOO_MANY_REQUESTS"
                : error.code === "ALREADY_GRANTED" || error.code === "ALREADY_PAID"
                  ? "CONFLICT"
                  : "BAD_REQUEST",
            message: error.message,
          });
        }
        throw error;
      }
    }),
});
