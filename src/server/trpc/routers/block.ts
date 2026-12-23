import { TRPCError } from "@trpc/server";
import { and, asc, eq, isNull, max } from "drizzle-orm";
import { z } from "zod";
import { blocks, profiles, uploads } from "@/db/schema";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import { parseAllowedMediaUrl } from "@/lib/renderer/embeds";
import {
  customStylesSchema,
  linkLayoutSchema,
  migrateBlockData,
  validateBlockData,
  type BlockData,
  type BlockType,
  type MediaBlockData,
  type SocialsBlockData,
} from "@/lib/schemas/bio";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";
import { isUnsafeVerdict, scanOutboundUrl } from "@/lib/trust/web-risk";
import { createTRPCRouter, protectedProcedure } from "../init";
import { assertWorkspaceFullAccess } from "./workspace";

const blockTypeInputSchema = z.enum([
  "LINK",
  "SOCIALS",
  "TEXT",
  "DIVIDER",
  "MEDIA",
  "FOLDER",
]);

function extractUrlsToScan(
  type: BlockType,
  url: string | null | undefined,
  data: unknown
): string[] {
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
  if (type === "MEDIA" && data && typeof data === "object") {
    const media = data as MediaBlockData;
    if (media.sourceUrl) urls.push(media.sourceUrl);
    if (media.embedUrl) urls.push(media.embedUrl);
  }
  return Array.from(new Set(urls));
}

function normalizeAndValidateBlockData(type: BlockType, raw: unknown): BlockData {
  if (type === "MEDIA" && raw && typeof raw === "object") {
    const candidate = raw as { sourceUrl?: unknown; embedUrl?: unknown };
    const rawMediaUrl =
      typeof candidate.sourceUrl === "string" && candidate.sourceUrl.trim().length > 0
        ? candidate.sourceUrl
        : typeof candidate.embedUrl === "string"
          ? candidate.embedUrl
          : "";

    const parsedEmbed = parseAllowedMediaUrl(rawMediaUrl);
    return validateBlockData("MEDIA", {
      v: 1,
      provider: parsedEmbed.provider,
      embedUrl: parsedEmbed.embedUrl,
      sourceUrl: parsedEmbed.sourceUrl,
      aspectRatio: parsedEmbed.aspectRatio,
    });
  }

  return validateBlockData(type, raw);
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
        parentFolderId: z.string().uuid().optional().nullable(),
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
        thumbnailUploadId: z.string().uuid().optional().nullable(),
        data: z.unknown(),
        customStyles: customStylesSchema.optional().nullable(),
        orderKey: z.string().min(1).max(64).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to add blocks."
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

      if (input.parentFolderId) {
        if (input.type === "FOLDER") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Folders cannot be nested inside another folder.",
          });
        }
        const [parent] = await ctx.db
          .select({ id: blocks.id, type: blocks.type })
          .from(blocks)
          .where(
            and(
              eq(blocks.id, input.parentFolderId),
              eq(blocks.profileId, profile.id)
            )
          )
          .limit(1);

        if (!parent || parent.type !== "FOLDER") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Parent folder does not exist on this profile.",
          });
        }
      }

      if (input.thumbnailUploadId) {
        const [ownedUpload] = await ctx.db
          .select({ id: uploads.id })
          .from(uploads)
          .where(
            and(
              eq(uploads.id, input.thumbnailUploadId),
              eq(uploads.workspaceId, ctx.workspace.id)
            )
          )
          .limit(1);
        if (!ownedUpload) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Thumbnail upload does not belong to this workspace.",
          });
        }
      }

      if (input.type === "LINK") {
        if (!input.url) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Link blocks require a valid destination URL.",
          });
        }
        const parsedLayout = linkLayoutSchema.safeParse(input.layout);
        if (!parsedLayout.success) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Unsupported Link block layout.",
          });
        }
      }

      let validatedData: BlockData;
      try {
        validatedData = normalizeAndValidateBlockData(input.type, input.data);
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
        const scopeCondition = input.parentFolderId
          ? and(
              eq(blocks.profileId, profile.id),
              eq(blocks.parentFolderId, input.parentFolderId)
            )
          : and(eq(blocks.profileId, profile.id), isNull(blocks.parentFolderId));

        const [maxRow] = await ctx.db
          .select({ maxKey: max(blocks.orderKey) })
          .from(blocks)
          .where(scopeCondition);

        const parsedMax = Number.parseInt(maxRow?.maxKey ?? "0", 10);
        const nextNumeric = Number.isFinite(parsedMax) && parsedMax >= 0 ? parsedMax + 1 : 1;
        orderKey = String(nextNumeric).padStart(6, "0");
      }

      const [created] = await ctx.db
        .insert(blocks)
        .values({
          profileId: profile.id,
          parentFolderId: input.parentFolderId ?? null,
          type: input.type,
          layout: input.layout,
          title: input.title,
          url: input.url ?? null,
          thumbnailUploadId: input.thumbnailUploadId ?? null,
          data: validatedData,
          customStyles: input.customStyles ?? null,
          orderKey,
        })
        .returning();

      await markProfileDirty({ profileId: profile.id, slug: profile.slug });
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
        thumbnailUploadId: z.string().uuid().optional().nullable(),
        parentFolderId: z.string().uuid().optional().nullable(),
        data: z.unknown().optional(),
        customStyles: customStylesSchema.optional().nullable(),
        orderKey: z.string().min(1).max(64).optional(),
        isHidden: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to edit blocks."
      );

      const [row] = await ctx.db
        .select({
          block: blocks,
          profileId: profiles.id,
          profileSlug: profiles.slug,
          workspaceId: profiles.workspaceId,
        })
        .from(blocks)
        .innerJoin(profiles, eq(profiles.id, blocks.profileId))
        .where(
          and(eq(blocks.id, input.blockId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Block not found." });
      }

      if (input.layout !== undefined && row.block.type === "LINK") {
        const parsedLayout = linkLayoutSchema.safeParse(input.layout);
        if (!parsedLayout.success) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Unsupported Link block layout.",
          });
        }
      }

      if (input.parentFolderId) {
        if (row.block.type === "FOLDER" || input.parentFolderId === row.block.id) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Folders cannot be nested inside a folder.",
          });
        }
        const [parent] = await ctx.db
          .select({ id: blocks.id, type: blocks.type })
          .from(blocks)
          .where(
            and(
              eq(blocks.id, input.parentFolderId),
              eq(blocks.profileId, row.profileId)
            )
          )
          .limit(1);
        if (!parent || parent.type !== "FOLDER") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Parent folder does not exist on this profile.",
          });
        }
      }

      if (input.thumbnailUploadId) {
        const [ownedUpload] = await ctx.db
          .select({ id: uploads.id })
          .from(uploads)
          .where(
            and(
              eq(uploads.id, input.thumbnailUploadId),
              eq(uploads.workspaceId, ctx.workspace.id)
            )
          )
          .limit(1);
        if (!ownedUpload) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Thumbnail upload does not belong to this workspace.",
          });
        }
      }

      let nextData: BlockData;
      try {
        nextData =
          input.data !== undefined
            ? normalizeAndValidateBlockData(row.block.type, input.data)
            : row.block.data;
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Invalid block data.",
        });
      }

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
          thumbnailUploadId:
            input.thumbnailUploadId !== undefined
              ? input.thumbnailUploadId
              : row.block.thumbnailUploadId,
          parentFolderId:
            input.parentFolderId !== undefined
              ? input.parentFolderId
              : row.block.parentFolderId,
          data: nextData,
          customStyles:
            input.customStyles !== undefined ? input.customStyles : row.block.customStyles,
          orderKey: input.orderKey ?? row.block.orderKey,
          isHidden: input.isHidden ?? row.block.isHidden,
          updatedAt: new Date(),
        })
        .where(eq(blocks.id, row.block.id))
        .returning();

      await markProfileDirty({ profileId: row.profileId, slug: row.profileSlug });
      return updated;
    }),

  reorder: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        parentFolderId: z.string().uuid().nullable().default(null),
        orderedBlockIds: z.array(z.string().uuid()).min(1).max(200),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to reorder blocks."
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

      const uniqueIds = Array.from(new Set(input.orderedBlockIds));
      const now = new Date();

      await ctx.db.transaction(async (tx) => {
        for (let index = 0; index < uniqueIds.length; index++) {
          const blockId = uniqueIds[index];
          const orderKey = String(index + 1).padStart(6, "0");
          await tx
            .update(blocks)
            .set({
              orderKey,
              parentFolderId: input.parentFolderId,
              updatedAt: now,
            })
            .where(and(eq(blocks.id, blockId), eq(blocks.profileId, profile.id)));
        }
      });

      await markProfileDirty({ profileId: profile.id, slug: profile.slug });
      return { reorderedCount: uniqueIds.length };
    }),

  delete: protectedProcedure
    .input(z.object({ blockId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to delete blocks."
      );

      const [existing] = await ctx.db
        .select({
          id: blocks.id,
          profileId: profiles.id,
          profileSlug: profiles.slug,
        })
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
      await markProfileDirty({ profileId: existing.profileId, slug: existing.profileSlug });
      return { deletedId: existing.id };
    }),
});
