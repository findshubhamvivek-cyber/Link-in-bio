import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, isNotNull, isNull, max } from "drizzle-orm";
import { z } from "zod";
import { blocks, profiles, profileTabs, uploads } from "@/db/schema";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import { buildStoredGateConfig } from "@/lib/gates/unlock";
import { parseAllowedMediaUrl } from "@/lib/renderer/embeds";
import {
  blockTypeSchema,
  customStylesSchema,
  gateInputSchema,
  linkLayoutSchema,
  migrateBlockData,
  sanitizeGateForClient,
  validateBlockData,
  type AnnounceBlockData,
  type BlockData,
  type BlockGateConfig,
  type BlockGateInput,
  type BlockType,
  type CalendarBlockData,
  type CountdownBlockData,
  type MediaBlockData,
  type SocialsBlockData,
} from "@/lib/schemas/bio";
import {
  removeBlockSchedulePurgeJobs,
  syncBlockSchedulePurgeJobs,
  toDateOrNull,
  validateScheduleWindow,
} from "@/lib/scheduling/schedule-purge";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";
import { isUnsafeVerdict, scanOutboundUrl } from "@/lib/trust/web-risk";
import { createTRPCRouter, protectedProcedure } from "../init";
import { assertWorkspaceFullAccess } from "./workspace";

const GATEABLE_BLOCK_TYPES = new Set<BlockType>(["LINK", "FILE_DOWNLOAD"]);

const scheduleIsoSchema = z.string().datetime({ offset: true }).optional().nullable();

function serializeBlockForClient<T extends typeof blocks.$inferSelect>(row: T) {
  const { gateConfig, ...rest } = row;
  return {
    ...rest,
    gate: sanitizeGateForClient(gateConfig),
    data: migrateBlockData(row.type, row.data),
  };
}

function parseAndValidateSchedule(
  publishAtRaw: string | Date | null | undefined,
  unpublishAtRaw: string | Date | null | undefined
): { publishAt: Date | null; unpublishAt: Date | null } {
  const publishAt = toDateOrNull(publishAtRaw);
  const unpublishAt = toDateOrNull(unpublishAtRaw);
  try {
    validateScheduleWindow(publishAt, unpublishAt);
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: error instanceof Error ? error.message : "Invalid schedule window.",
    });
  }
  return { publishAt, unpublishAt };
}

function resolveStoredGate(
  type: BlockType,
  inputGate: BlockGateInput | null | undefined,
  existingGate: BlockGateConfig | null | undefined
): BlockGateConfig | null {
  if (inputGate === undefined) {
    return existingGate ?? null;
  }
  if (inputGate === null || inputGate.type === "none") {
    return null;
  }
  if (!GATEABLE_BLOCK_TYPES.has(type)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Access gates are supported on Link and File Download blocks.",
    });
  }
  try {
    return buildStoredGateConfig(inputGate, existingGate);
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: error instanceof Error ? error.message : "Invalid gate configuration.",
    });
  }
}

function isHttpUrl(value: string | null | undefined): value is string {
  return Boolean(value && (value.startsWith("http://") || value.startsWith("https://")));
}

function extractUrlsToScan(
  type: BlockType,
  url: string | null | undefined,
  data: unknown
): string[] {
  const urls: string[] = [];
  if (isHttpUrl(url)) {
    urls.push(url);
  }
  if (!data || typeof data !== "object") {
    return urls;
  }
  if (type === "SOCIALS") {
    const items = (data as SocialsBlockData).items ?? [];
    for (const item of items) {
      if (isHttpUrl(item.url)) urls.push(item.url);
    }
  } else if (type === "MEDIA") {
    const media = data as MediaBlockData;
    if (isHttpUrl(media.sourceUrl)) urls.push(media.sourceUrl);
    if (isHttpUrl(media.embedUrl)) urls.push(media.embedUrl);
  } else if (type === "ANNOUNCE") {
    const announce = data as AnnounceBlockData;
    if (isHttpUrl(announce.ctaUrl)) urls.push(announce.ctaUrl);
  } else if (type === "COUNTDOWN") {
    const countdown = data as CountdownBlockData;
    if (isHttpUrl(countdown.ctaUrl)) urls.push(countdown.ctaUrl);
  } else if (type === "CALENDAR") {
    const calendar = data as CalendarBlockData;
    for (const item of calendar.items ?? []) {
      if (isHttpUrl(item.url)) urls.push(item.url);
    }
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
        .where(and(eq(blocks.profileId, profile.id), isNull(blocks.deletedAt)))
        .orderBy(asc(blocks.orderKey), asc(blocks.createdAt));

      return rows.map((row) => serializeBlockForClient(row));
    }),

  create: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        tabId: z.string().uuid().optional().nullable(),
        parentFolderId: z.string().uuid().optional().nullable(),
        type: blockTypeSchema,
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
        fileUploadId: z.string().uuid().optional().nullable(),
        data: z.unknown(),
        customStyles: customStylesSchema.optional().nullable(),
        gateConfig: gateInputSchema.optional().nullable(),
        publishAt: scheduleIsoSchema,
        unpublishAt: scheduleIsoSchema,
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

      if (input.tabId) {
        const [ownedTab] = await ctx.db
          .select({ id: profileTabs.id })
          .from(profileTabs)
          .where(and(eq(profileTabs.id, input.tabId), eq(profileTabs.profileId, profile.id)))
          .limit(1);
        if (!ownedTab) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected tab does not belong to this profile.",
          });
        }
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
              eq(blocks.profileId, profile.id),
              isNull(blocks.deletedAt)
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

      if (input.fileUploadId) {
        const [ownedFile] = await ctx.db
          .select({ id: uploads.id, isPrivate: uploads.isPrivate })
          .from(uploads)
          .where(
            and(
              eq(uploads.id, input.fileUploadId),
              eq(uploads.workspaceId, ctx.workspace.id)
            )
          )
          .limit(1);
        if (!ownedFile || !ownedFile.isPrivate) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Downloadable file upload does not exist in this workspace.",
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
              eq(blocks.parentFolderId, input.parentFolderId),
              isNull(blocks.deletedAt)
            )
          : and(
              eq(blocks.profileId, profile.id),
              isNull(blocks.parentFolderId),
              isNull(blocks.deletedAt)
            );

        const [maxRow] = await ctx.db
          .select({ maxKey: max(blocks.orderKey) })
          .from(blocks)
          .where(scopeCondition);

        const parsedMax = Number.parseInt(maxRow?.maxKey ?? "0", 10);
        const nextNumeric = Number.isFinite(parsedMax) && parsedMax >= 0 ? parsedMax + 1 : 1;
        orderKey = String(nextNumeric).padStart(6, "0");
      }

      const { publishAt, unpublishAt } = parseAndValidateSchedule(
        input.publishAt,
        input.unpublishAt
      );
      const storedGateConfig = resolveStoredGate(input.type, input.gateConfig, null);

      const [created] = await ctx.db
        .insert(blocks)
        .values({
          profileId: profile.id,
          tabId: input.tabId ?? null,
          parentFolderId: input.parentFolderId ?? null,
          type: input.type,
          layout: input.layout,
          title: input.title,
          url: input.url ?? null,
          thumbnailUploadId: input.thumbnailUploadId ?? null,
          fileUploadId: input.fileUploadId ?? null,
          data: validatedData,
          customStyles: input.customStyles ?? null,
          gateConfig: storedGateConfig,
          publishAt,
          unpublishAt,
          orderKey,
        })
        .returning();

      if (created.publishAt || created.unpublishAt) {
        await syncBlockSchedulePurgeJobs({
          blockId: created.id,
          profileId: profile.id,
          slug: profile.slug,
          publishAt: created.publishAt,
          unpublishAt: created.unpublishAt,
        });
      }

      await markProfileDirty({ profileId: profile.id, slug: profile.slug });
      return serializeBlockForClient(created);
    }),

  update: protectedProcedure
    .input(
      z.object({
        blockId: z.string().uuid(),
        tabId: z.string().uuid().optional().nullable(),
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
        fileUploadId: z.string().uuid().optional().nullable(),
        parentFolderId: z.string().uuid().optional().nullable(),
        data: z.unknown().optional(),
        customStyles: customStylesSchema.optional().nullable(),
        gateConfig: gateInputSchema.optional().nullable(),
        publishAt: scheduleIsoSchema,
        unpublishAt: scheduleIsoSchema,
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
          and(
            eq(blocks.id, input.blockId),
            eq(profiles.workspaceId, ctx.workspace.id),
            isNull(blocks.deletedAt)
          )
        )
        .limit(1);

      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Block not found." });
      }

      if (input.tabId) {
        const [ownedTab] = await ctx.db
          .select({ id: profileTabs.id })
          .from(profileTabs)
          .where(
            and(eq(profileTabs.id, input.tabId), eq(profileTabs.profileId, row.profileId))
          )
          .limit(1);
        if (!ownedTab) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected tab does not belong to this profile.",
          });
        }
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
              eq(blocks.profileId, row.profileId),
              isNull(blocks.deletedAt)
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

      if (input.fileUploadId) {
        const [ownedFile] = await ctx.db
          .select({ id: uploads.id, isPrivate: uploads.isPrivate })
          .from(uploads)
          .where(
            and(
              eq(uploads.id, input.fileUploadId),
              eq(uploads.workspaceId, ctx.workspace.id)
            )
          )
          .limit(1);
        if (!ownedFile || !ownedFile.isPrivate) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Downloadable file upload does not exist in this workspace.",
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

      const { publishAt: nextPublishAt, unpublishAt: nextUnpublishAt } =
        parseAndValidateSchedule(
          input.publishAt !== undefined ? input.publishAt : row.block.publishAt,
          input.unpublishAt !== undefined ? input.unpublishAt : row.block.unpublishAt
        );

      const nextGateConfig = resolveStoredGate(
        row.block.type,
        input.gateConfig,
        row.block.gateConfig
      );

      const [updated] = await ctx.db
        .update(blocks)
        .set({
          tabId: input.tabId !== undefined ? input.tabId : row.block.tabId,
          title: input.title ?? row.block.title,
          url: nextUrl,
          layout: input.layout ?? row.block.layout,
          thumbnailUploadId:
            input.thumbnailUploadId !== undefined
              ? input.thumbnailUploadId
              : row.block.thumbnailUploadId,
          fileUploadId:
            input.fileUploadId !== undefined
              ? input.fileUploadId
              : row.block.fileUploadId,
          parentFolderId:
            input.parentFolderId !== undefined
              ? input.parentFolderId
              : row.block.parentFolderId,
          data: nextData,
          customStyles:
            input.customStyles !== undefined ? input.customStyles : row.block.customStyles,
          gateConfig: nextGateConfig,
          publishAt: nextPublishAt,
          unpublishAt: nextUnpublishAt,
          orderKey: input.orderKey ?? row.block.orderKey,
          isHidden: input.isHidden ?? row.block.isHidden,
          updatedAt: new Date(),
        })
        .where(eq(blocks.id, row.block.id))
        .returning();

      const scheduleTouched =
        input.publishAt !== undefined ||
        input.unpublishAt !== undefined ||
        input.isHidden !== undefined;

      if (scheduleTouched) {
        if (updated.isHidden) {
          await removeBlockSchedulePurgeJobs(updated.id);
        } else if (
          updated.publishAt ||
          updated.unpublishAt ||
          row.block.publishAt ||
          row.block.unpublishAt
        ) {
          await syncBlockSchedulePurgeJobs({
            blockId: updated.id,
            profileId: row.profileId,
            slug: row.profileSlug,
            publishAt: updated.publishAt,
            unpublishAt: updated.unpublishAt,
          });
        }
      }

      await markProfileDirty({ profileId: row.profileId, slug: row.profileSlug });
      return serializeBlockForClient(updated);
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
            .where(
              and(
                eq(blocks.id, blockId),
                eq(blocks.profileId, profile.id),
                isNull(blocks.deletedAt)
              )
            );
        }
      });

      await markProfileDirty({ profileId: profile.id, slug: profile.slug });
      return { reorderedCount: uniqueIds.length };
    }),

  /**
   * Soft-deletes a block into the 30-day Trash (also soft-deletes children if deleting a folder).
   */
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
          type: blocks.type,
          profileId: profiles.id,
          profileSlug: profiles.slug,
        })
        .from(blocks)
        .innerJoin(profiles, eq(profiles.id, blocks.profileId))
        .where(
          and(
            eq(blocks.id, input.blockId),
            eq(profiles.workspaceId, ctx.workspace.id),
            isNull(blocks.deletedAt)
          )
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Block not found." });
      }

      const now = new Date();
      const trashedIds = await ctx.db.transaction(async (tx) => {
        const ids = [existing.id];
        await tx
          .update(blocks)
          .set({ deletedAt: now, updatedAt: now })
          .where(eq(blocks.id, existing.id));

        if (existing.type === "FOLDER") {
          const trashedChildren = await tx
            .update(blocks)
            .set({ deletedAt: now, updatedAt: now })
            .where(
              and(eq(blocks.parentFolderId, existing.id), isNull(blocks.deletedAt))
            )
            .returning({ id: blocks.id });
          for (const child of trashedChildren) {
            ids.push(child.id);
          }
        }
        return ids;
      });

      for (const id of trashedIds) {
        await removeBlockSchedulePurgeJobs(id);
      }

      await markProfileDirty({ profileId: existing.profileId, slug: existing.profileSlug });
      return { deletedId: existing.id, trashedAt: now.toISOString() };
    }),

  listTrash: protectedProcedure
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
        .where(and(eq(blocks.profileId, profile.id), isNotNull(blocks.deletedAt)))
        .orderBy(desc(blocks.deletedAt));

      return rows.map((row) => serializeBlockForClient(row));
    }),

  restore: protectedProcedure
    .input(z.object({ blockId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to restore trashed blocks."
      );

      const [existing] = await ctx.db
        .select({
          block: blocks,
          profileId: profiles.id,
          profileSlug: profiles.slug,
        })
        .from(blocks)
        .innerJoin(profiles, eq(profiles.id, blocks.profileId))
        .where(
          and(
            eq(blocks.id, input.blockId),
            eq(profiles.workspaceId, ctx.workspace.id),
            isNotNull(blocks.deletedAt)
          )
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Trashed block not found." });
      }

      // If parent folder is still deleted or missing, promote restored block to top-level
      let nextParentFolderId = existing.block.parentFolderId;
      if (nextParentFolderId) {
        const [activeParent] = await ctx.db
          .select({ id: blocks.id })
          .from(blocks)
          .where(and(eq(blocks.id, nextParentFolderId), isNull(blocks.deletedAt)))
          .limit(1);
        if (!activeParent) {
          nextParentFolderId = null;
        }
      }

      const [restored] = await ctx.db
        .update(blocks)
        .set({
          deletedAt: null,
          parentFolderId: nextParentFolderId,
          updatedAt: new Date(),
        })
        .where(eq(blocks.id, existing.block.id))
        .returning();

      if (!restored.isHidden && (restored.publishAt || restored.unpublishAt)) {
        await syncBlockSchedulePurgeJobs({
          blockId: restored.id,
          profileId: existing.profileId,
          slug: existing.profileSlug,
          publishAt: restored.publishAt,
          unpublishAt: restored.unpublishAt,
        });
      }

      await markProfileDirty({ profileId: existing.profileId, slug: existing.profileSlug });
      return serializeBlockForClient(restored);
    }),

  purgeDeleted: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        blockId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to empty trash."
      );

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

      const whereClause = input.blockId
        ? and(
            eq(blocks.id, input.blockId),
            eq(blocks.profileId, profile.id),
            isNotNull(blocks.deletedAt)
          )
        : and(eq(blocks.profileId, profile.id), isNotNull(blocks.deletedAt));

      const removed = await ctx.db
        .delete(blocks)
        .where(whereClause)
        .returning({ id: blocks.id });

      for (const r of removed) {
        await removeBlockSchedulePurgeJobs(r.id);
      }

      return { purgedCount: removed.length };
    }),
});
