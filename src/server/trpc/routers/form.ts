import { TRPCError } from "@trpc/server";
import { and, count, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { blocks, formSubmissions, profiles } from "@/db/schema";
import { buildFormSubmissionsCsv } from "@/lib/forms/csv";
import { migrateBlockData, type FormBlockData } from "@/lib/schemas/bio";
import { createTRPCRouter, protectedProcedure } from "../init";
import { assertWorkspaceFullAccess } from "./workspace";

export const formRouter = createTRPCRouter({
  countsByProfile: protectedProcedure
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

      const rows = await ctx.db
        .select({
          blockId: formSubmissions.blockId,
          total: count(),
        })
        .from(formSubmissions)
        .where(eq(formSubmissions.profileId, profile.id))
        .groupBy(formSubmissions.blockId);

      const counts: Record<string, number> = {};
      for (const r of rows) {
        counts[r.blockId] = Number(r.total);
      }
      return counts;
    }),

  listSubmissions: protectedProcedure
    .input(
      z.object({
        blockId: z.string().uuid(),
        limit: z.number().int().min(1).max(200).default(50),
      })
    )
    .query(async ({ ctx, input }) => {
      const [blockRow] = await ctx.db
        .select({
          block: blocks,
        })
        .from(blocks)
        .innerJoin(profiles, eq(profiles.id, blocks.profileId))
        .where(
          and(eq(blocks.id, input.blockId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!blockRow) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Form block not found." });
      }

      const rows = await ctx.db
        .select({
          id: formSubmissions.id,
          email: formSubmissions.email,
          answers: formSubmissions.answers,
          sourceType: formSubmissions.sourceType,
          createdAt: formSubmissions.createdAt,
        })
        .from(formSubmissions)
        .where(eq(formSubmissions.blockId, blockRow.block.id))
        .orderBy(desc(formSubmissions.createdAt))
        .limit(input.limit);

      return {
        blockId: blockRow.block.id,
        blockTitle: blockRow.block.title,
        submissions: rows,
      };
    }),

  exportCsv: protectedProcedure
    .input(z.object({ blockId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const env = getEnv();
      const [blockRow] = await ctx.db
        .select({
          block: blocks,
        })
        .from(blocks)
        .innerJoin(profiles, eq(profiles.id, blocks.profileId))
        .where(
          and(eq(blocks.id, input.blockId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!blockRow) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Form block not found." });
      }

      const rows = await ctx.db
        .select({
          id: formSubmissions.id,
          email: formSubmissions.email,
          answers: formSubmissions.answers,
          sourceType: formSubmissions.sourceType,
          createdAt: formSubmissions.createdAt,
        })
        .from(formSubmissions)
        .where(eq(formSubmissions.blockId, blockRow.block.id))
        .orderBy(desc(formSubmissions.createdAt))
        .limit(env.FORM_SUBMISSION_EXPORT_MAX_ROWS);

      let fields: FormBlockData["fields"] = [];
      if (blockRow.block.type === "FORM") {
        const parsed = migrateBlockData("FORM", blockRow.block.data) as FormBlockData;
        fields = parsed.fields;
      } else if (
        blockRow.block.gateConfig?.requireName ||
        rows.some((r) => typeof r.answers?.name === "string" && r.answers.name.length > 0)
      ) {
        fields = [{ id: "name", label: "Name", type: "text", required: false }];
      }

      const csv = buildFormSubmissionsCsv(fields, rows);
      return {
        filename: `form-submissions-${blockRow.block.id.slice(0, 8)}.csv`,
        rowCount: rows.length,
        csv,
      };
    }),

  deleteSubmission: protectedProcedure
    .input(z.object({ submissionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to manage form submissions."
      );

      const [deleted] = await ctx.db
        .delete(formSubmissions)
        .where(
          and(
            eq(formSubmissions.id, input.submissionId),
            eq(formSubmissions.workspaceId, ctx.workspace.id)
          )
        )
        .returning({ id: formSubmissions.id });

      if (!deleted) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found." });
      }

      return { deletedId: deleted.id };
    }),
});
