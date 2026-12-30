import { TRPCError } from "@trpc/server";
import { count, eq } from "drizzle-orm";
import { z } from "zod";
import { profiles, workspaces } from "@/db/schema";
import { buildInAppEntitlementBanner } from "@/lib/billing/reminders";
import { assertWorkspaceRole, createTRPCRouter, protectedProcedure } from "../init";

export function isWorkspaceFullAccess(
  workspace: { accessExpiresAt: Date; graceEndsAt: Date | null },
  now: Date = new Date()
): boolean {
  if (now < workspace.accessExpiresAt) {
    return true;
  }
  if (workspace.graceEndsAt && now < workspace.graceEndsAt) {
    return true;
  }
  return false;
}

export function assertWorkspaceFullAccess(
  workspace: { accessExpiresAt: Date; graceEndsAt: Date | null },
  message = "Your workspace is in Lite mode. Reactivate your plan to make edits."
): void {
  if (!isWorkspaceFullAccess(workspace)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message,
    });
  }
}

export const workspaceRouter = createTRPCRouter({
  current: protectedProcedure.query(async ({ ctx }) => {
    const now = new Date();
    const [profileCountRow] = await ctx.db
      .select({ total: count() })
      .from(profiles)
      .where(eq(profiles.workspaceId, ctx.workspace.id));

    return {
      workspace: ctx.workspace,
      role: ctx.workspaceRole,
      userTimezone: ctx.user.timezone,
      profileCount: Number(profileCountRow?.total ?? 0),
      accessMode: isWorkspaceFullAccess(ctx.workspace, now)
        ? ("FULL" as const)
        : ("LITE" as const),
      banner: buildInAppEntitlementBanner(ctx.workspace, now),
    };
  }),

  update: protectedProcedure
    .input(
      z.object({
        name: z.string().trim().min(2).max(80),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to update workspace settings."
      );
      assertWorkspaceRole(
        ctx.workspaceRole,
        ["OWNER", "ADMIN"],
        "Only workspace owners and admins can update workspace settings."
      );

      const [updated] = await ctx.db
        .update(workspaces)
        .set({ name: input.name, updatedAt: new Date() })
        .where(eq(workspaces.id, ctx.workspace.id))
        .returning();

      return updated;
    }),
});
