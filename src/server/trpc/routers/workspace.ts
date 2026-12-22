import { count, eq } from "drizzle-orm";
import { z } from "zod";
import { profiles, workspaces } from "@/db/schema";
import { createTRPCRouter, protectedProcedure } from "../init";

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

export const workspaceRouter = createTRPCRouter({
  current: protectedProcedure.query(async ({ ctx }) => {
    const [profileCountRow] = await ctx.db
      .select({ total: count() })
      .from(profiles)
      .where(eq(profiles.workspaceId, ctx.workspace.id));

    return {
      workspace: ctx.workspace,
      role: ctx.workspaceRole,
      profileCount: Number(profileCountRow?.total ?? 0),
      accessMode: isWorkspaceFullAccess(ctx.workspace) ? ("FULL" as const) : ("LITE" as const),
    };
  }),

  update: protectedProcedure
    .input(
      z.object({
        name: z.string().trim().min(2).max(80),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [updated] = await ctx.db
        .update(workspaces)
        .set({ name: input.name, updatedAt: new Date() })
        .where(eq(workspaces.id, ctx.workspace.id))
        .returning();

      return updated;
    }),
});
