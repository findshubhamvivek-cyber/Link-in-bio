import { TRPCError } from "@trpc/server";
import { and, asc, eq, max } from "drizzle-orm";
import { z } from "zod";
import { blocks, profiles } from "@/db/schema";
import {
  customStylesSchema,
  migrateBlockData,
  validateBlockData,
  type BlockType,
  type SocialsBlockData,
} from "@/lib/schemas/bio";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";
import { isUnsafeVerdict, scanOutboundUrl } from "@/lib/trust/web-risk";
import { createTRPCRouter, protectedProcedure } from "../init";

const blockTypeInputSchema = z.enum([
  "LINK",
  "SOCIALS",
  "TEXT",
  "DIVIDER",
  "MEDIA",
  "FOLDER",
]);

function extractUrlsToScan(type: BlockType, url: string | null | undefined, data: unknown): string[] {
  const urls: string[] = [];
  if (url && (url.startsWith("http://") || url.startsWith("https://"))) {
    urls.push(url);
  }
  if (type === "SOCIALS" && data && typeof data === "object") {
    const items = (data as SocialsBlockData).items ?? [];
    for (const item of items) {
      if (item.url.startsWith("http://") || item.url.startsWith("https://")) {
        urls.push(item.url);
      }
    }
  }
  return urls;
}

export const blockRouter = createTRPCRouter({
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

      const rows = await ctx.db
        .select()
        .from(blocks)
        .where(eq(blocks.profileId, profile.id))
        .orderBy(asc(blocks.orderKey), asc(blocks.createdAt));

      return rows.map((row) => ({
        ...row,
        data: migrateBlockData(row.type, row.data),
      }));
    }),

  create: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        type: blockTypeInputSchema,
        layout: z.string().min(1).max(40).default("button"),
        title: z.string().trim().max(160).default(""),
        url: z
          .string()
          .url()
          .refine((value) => value.startsWith("https://") || value.startsWith("http://"), {
            message: "URL must start with http:// or https://",
          })
          .optional()
          .nullable(),
        data: z.unknown(),
        customStyles: customStylesSchema.optional().nullable(),
        orderKey: z.string().min(1).max(64).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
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

      if (input.type === "LINK" && !input.url) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Link blocks require a valid destination URL.",
        });
      }

      let validatedData;
      try {
        validatedData = validateBlockData(input.type, input.data);
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Invalid block data.",
        });
      }

      const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", ctx.db);
      for (const candidateUrl of extractUrlsToScan(input.type, input.url, validatedData)) {
        const scan = await scanOutboundUrl(candidateUrl, { db: ctx.db });
        if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This URL was flagged as unsafe (${scan.verdict}) and cannot be saved.`,
          });
        }
      }

      let orderKey = input.orderKey;
      if (!orderKey) {
        const [maxRow] = await ctx.db
          .select({ maxKey: max(blocks.orderKey) })
          .from(blocks)
          .where(eq(blocks.profileId, profile.id));
        const parsedMax = Number.parseInt(maxRow?.maxKey ?? "0", 10);
        const nextNumeric = Number.isFinite(parsedMax) && parsedMax >= 0 ? parsedMax + 1 : 1;
        orderKey = String(nextNumeric).padStart(6, "0");
      }

      const [created] = await ctx.db
        .insert(blocks)
        .values({
          profileId: profile.id,
          type: input.type,
          layout: input.layout,
          title: input.title,
          url: input.url ?? null,
          data: validatedData,
          customStyles: input.customStyles ?? null,
          orderKey,
        })
        .returning();

      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        blockId: z.string().uuid(),
        title: z.string().trim().max(160).optional(),
        url: z
          .string()
          .url()
          .refine((value) => value.startsWith("https://") || value.startsWith("http://"), {
            message: "URL must start with http:// or https://",
          })
          .optional()
          .nullable(),
        layout: z.string().min(1).max(40).optional(),
        data: z.unknown().optional(),
        customStyles: customStylesSchema.optional().nullable(),
        orderKey: z.string().min(1).max(64).optional(),
        isHidden: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [row] = await ctx.db
        .select({ block: blocks, workspaceId: profiles.workspaceId })
        .from(blocks)
        .innerJoin(profiles, eq(profiles.id, blocks.profileId))
        .where(
          and(eq(blocks.id, input.blockId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Block not found." });
      }

      const nextData =
        input.data !== undefined ? validateBlockData(row.block.type, input.data) : row.block.data;
      const nextUrl = input.url !== undefined ? input.url : row.block.url;

      const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", ctx.db);
      for (const candidateUrl of extractUrlsToScan(row.block.type, nextUrl, nextData)) {
        const scan = await scanOutboundUrl(candidateUrl, { db: ctx.db });
        if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This URL was flagged as unsafe (${scan.verdict}) and cannot be saved.`,
          });
        }
      }

      const [updated] = await ctx.db
        .update(blocks)
        .set({
          title: input.title ?? row.block.title,
          url: nextUrl,
          layout: input.layout ?? row.block.layout,
          data: nextData,
          customStyles:
            input.customStyles !== undefined ? input.customStyles : row.block.customStyles,
          orderKey: input.orderKey ?? row.block.orderKey,
          isHidden: input.isHidden ?? row.block.isHidden,
          updatedAt: new Date(),
        })
        .where(eq(blocks.id, row.block.id))
        .returning();

      return updated;
    }),

  delete: protectedProcedure
    .input(z.object({ blockId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [existing] = await ctx.db
        .select({ id: blocks.id })
        .from(blocks)
        .innerJoin(profiles, eq(profiles.id, blocks.profileId))
        .where(
          and(eq(blocks.id, input.blockId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Block not found." });
      }

      await ctx.db.delete(blocks).where(eq(blocks.id, existing.id));
      return { deletedId: existing.id };
    }),
});
