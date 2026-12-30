import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, isNotNull, isNull, max } from "drizzle-orm";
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
  type BlockData,
  type BlockGateConfig,
  type BlockGateInput,
  type BlockType,
} from "@/lib/schemas/bio";
import {
  removeBlockSchedulePurgeJobs,
  syncBlockSchedulePurgeJobs,
  toDateOrNull,
  validateScheduleWindow,
} from "@/lib/scheduling/schedule-purge";
import { cleanupUnreferencedUploads } from "@/lib/storage/cleanup";
import {
  extractBlockOutboundUrls,
  extractBlockTexts,
} from "@/lib/trust/block-urls";
import {
  evaluateContentRules,
  queueProfileForSafetyReview,
} from "@/lib/trust/content-rules";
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

async function resolveStoredGate(
  type: BlockType,
  inputGate: BlockGateInput | null | undefined,
  existingGate: BlockGateConfig | null | undefined
): Promise<BlockGateConfig | null> {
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
    return await buildStoredGateConfig(inputGate, existingGate);
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: error instanceof Error ? error.message : "Invalid gate configuration.",
    });
  }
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

      let effectiveTabId = input.tabId ?? null;

      if (input.parentFolderId) {
        if (input.type === "FOLDER") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Folders cannot be nested inside another folder.",
          });
        }
        const [parent] = await ctx.db
          .select({ id: blocks.id, type: blocks.type, tabId: blocks.tabId })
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
        // Children always inherit their parent folder's tabId so folder moves never orphan children
        effectiveTabId = parent.tabId;
      }

      if (input.thumbnailUploadId) {
        const [ownedUpload] = await ctx.db
          .select({ id: uploads.id })
          .from(uploads)
          .where(
            and(
              eq(uploads.id, input.thumbnailUploadId),
              eq(uploads.workspaceId, ctx.workspace.id),
              eq(uploads.isPrivate, false)
            )
          )
          .limit(1);
        if (!ownedUpload) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Public thumbnail upload does not belong to this workspace.",
          });
        }
      }

      if (input.type === "FILE_DOWNLOAD" && !input.fileUploadId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "File Download blocks require a confirmed private file upload.",
        });
      }

      if (input.fileUploadId) {
        const [ownedFile] = await ctx.db
          .select({
            id: uploads.id,
            isPrivate: uploads.isPrivate,
            status: uploads.status,
          })
          .from(uploads)
          .where(
            and(
              eq(uploads.id, input.fileUploadId),
              eq(uploads.workspaceId, ctx.workspace.id)
            )
          )
          .limit(1);
        if (!ownedFile || !ownedFile.isPrivate || ownedFile.status !== "READY") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Confirmed downloadable file upload does not exist in this workspace.",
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

      const outboundUrls = extractBlockOutboundUrls(input.type, input.url, validatedData);
      const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", ctx.db);
      for (const candidateUrl of outboundUrls) {
        const scan = await scanOutboundUrl(candidateUrl, { db: ctx.db });
        if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This URL was flagged as unsafe (${scan.verdict}) and cannot be saved.`,
          });
        }
      }

      const contentEval = evaluateContentRules({
        urls: outboundUrls,
        texts: extractBlockTexts(input.type, input.title, validatedData),
      });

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
      const storedGateConfig = await resolveStoredGate(input.type, input.gateConfig, null);

      const [created] = await ctx.db
        .insert(blocks)
        .values({
          profileId: profile.id,
          tabId: effectiveTabId,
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
          isHidden: contentEval.flagged && enforceWebRisk ? true : false,
          orderKey,
        })
        .returning();

      if (contentEval.flagged) {
        await queueProfileForSafetyReview({
          profileId: profile.id,
          slug: profile.slug,
          reason: "automated_content_rule",
          details: `Block ${created.id} (${created.type}) flagged: ${contentEval.reasons.join("; ")}`,
          db: ctx.db,
          notifyAdmin: true,
        });
      }

      if (!created.isHidden && (created.publishAt || created.unpublishAt)) {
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

      const nextParentFolderId =
        input.parentFolderId !== undefined ? input.parentFolderId : row.block.parentFolderId;

      let effectiveTabId = input.tabId !== undefined ? input.tabId : row.block.tabId;

      if (nextParentFolderId) {
        if (row.block.type === "FOLDER" || nextParentFolderId === row.block.id) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Folders cannot be nested inside a folder.",
          });
        }
        const [parent] = await ctx.db
          .select({ id: blocks.id, type: blocks.type, tabId: blocks.tabId })
          .from(blocks)
          .where(
            and(
              eq(blocks.id, nextParentFolderId),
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
        effectiveTabId = parent.tabId;
      }

      if (input.thumbnailUploadId) {
        const [ownedUpload] = await ctx.db
          .select({ id: uploads.id })
          .from(uploads)
          .where(
            and(
              eq(uploads.id, input.thumbnailUploadId),
              eq(uploads.workspaceId, ctx.workspace.id),
              eq(uploads.isPrivate, false)
            )
          )
          .limit(1);
        if (!ownedUpload) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Public thumbnail upload does not belong to this workspace.",
          });
        }
      }

      if (input.fileUploadId) {
        const [ownedFile] = await ctx.db
          .select({
            id: uploads.id,
            isPrivate: uploads.isPrivate,
            status: uploads.status,
          })
          .from(uploads)
          .where(
            and(
              eq(uploads.id, input.fileUploadId),
              eq(uploads.workspaceId, ctx.workspace.id)
            )
          )
          .limit(1);
        if (!ownedFile || !ownedFile.isPrivate || ownedFile.status !== "READY") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Confirmed downloadable file upload does not exist in this workspace.",
          });
        }
      }

      const nextFileUploadId =
        input.fileUploadId !== undefined ? input.fileUploadId : row.block.fileUploadId;
      if (row.block.type === "FILE_DOWNLOAD" && !nextFileUploadId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "File Download blocks require a confirmed private file upload.",
        });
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
      if (row.block.type === "LINK" && !nextUrl) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Link blocks require a valid destination URL.",
        });
      }
      const nextTitle = input.title ?? row.block.title;

      const outboundUrls = extractBlockOutboundUrls(row.block.type, nextUrl, nextData);
      const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", ctx.db);
      for (const candidateUrl of outboundUrls) {
        const scan = await scanOutboundUrl(candidateUrl, { db: ctx.db });
        if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This URL was flagged as unsafe (${scan.verdict}) and cannot be saved.`,
          });
        }
      }

      const contentEval = evaluateContentRules({
        urls: outboundUrls,
        texts: extractBlockTexts(row.block.type, nextTitle, nextData),
      });

      const { publishAt: nextPublishAt, unpublishAt: nextUnpublishAt } =
        parseAndValidateSchedule(
          input.publishAt !== undefined ? input.publishAt : row.block.publishAt,
          input.unpublishAt !== undefined ? input.unpublishAt : row.block.unpublishAt
        );

      const nextGateConfig = await resolveStoredGate(
        row.block.type,
        input.gateConfig,
        row.block.gateConfig
      );

      const effectiveIsHidden =
        contentEval.flagged && enforceWebRisk
          ? true
          : (input.isHidden ?? row.block.isHidden);

      const now = new Date();
      const updated = await ctx.db.transaction(async (tx) => {
        const [saved] = await tx
          .update(blocks)
          .set({
            tabId: effectiveTabId,
            title: nextTitle,
            url: nextUrl,
            layout: input.layout ?? row.block.layout,
            thumbnailUploadId:
              input.thumbnailUploadId !== undefined
                ? input.thumbnailUploadId
                : row.block.thumbnailUploadId,
            fileUploadId: nextFileUploadId,
            parentFolderId: nextParentFolderId,
            data: nextData,
            customStyles:
              input.customStyles !== undefined ? input.customStyles : row.block.customStyles,
            gateConfig: nextGateConfig,
            publishAt: nextPublishAt,
            unpublishAt: nextUnpublishAt,
            orderKey: input.orderKey ?? row.block.orderKey,
            isHidden: effectiveIsHidden,
            updatedAt: now,
          })
          .where(eq(blocks.id, row.block.id))
          .returning();

        // Cascade tabId updates to child blocks when a FOLDER moves between tabs
        if (row.block.type === "FOLDER" && effectiveTabId !== row.block.tabId) {
          await tx
            .update(blocks)
            .set({ tabId: effectiveTabId, updatedAt: now })
            .where(eq(blocks.parentFolderId, row.block.id));
        }

        return saved;
      });

      if (contentEval.flagged) {
        await queueProfileForSafetyReview({
          profileId: row.profileId,
          slug: row.profileSlug,
          reason: "automated_content_rule",
          details: `Block ${updated.id} (${updated.type}) flagged on update: ${contentEval.reasons.join("; ")}`,
          db: ctx.db,
          notifyAdmin: true,
        });
      }

      const scheduleTouched =
        input.publishAt !== undefined ||
        input.unpublishAt !== undefined ||
        input.isHidden !== undefined ||
        (contentEval.flagged && enforceWebRisk);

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

      let folderTabId: string | null | undefined;
      if (input.parentFolderId) {
        const [parentFolder] = await ctx.db
          .select({ id: blocks.id, type: blocks.type, tabId: blocks.tabId })
          .from(blocks)
          .where(
            and(
              eq(blocks.id, input.parentFolderId),
              eq(blocks.profileId, profile.id),
              isNull(blocks.deletedAt)
            )
          )
          .limit(1);

        if (!parentFolder || parentFolder.type !== "FOLDER") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Target parent folder does not exist on this profile.",
          });
        }
        folderTabId = parentFolder.tabId;
      }

      const targetRows = await ctx.db
        .select({ id: blocks.id, type: blocks.type })
        .from(blocks)
        .where(
          and(
            eq(blocks.profileId, profile.id),
            inArray(blocks.id, uniqueIds),
            isNull(blocks.deletedAt)
          )
        );

      const validTargetById = new Map(targetRows.map((row) => [row.id, row]));

      if (input.parentFolderId) {
        for (const row of targetRows) {
          if (row.type === "FOLDER" || row.id === input.parentFolderId) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Folders cannot be nested inside another folder.",
            });
          }
        }
      }

      const validUniqueIds = uniqueIds.filter((id) => validTargetById.has(id));
      const validSet = new Set(validUniqueIds);

      // Preserve relative order of any active siblings in this scope omitted from partial reorder requests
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

      const existingSiblings = await ctx.db
        .select({ id: blocks.id })
        .from(blocks)
        .where(scopeCondition)
        .orderBy(asc(blocks.orderKey), asc(blocks.createdAt));

      const finalOrderedIds = [
        ...validUniqueIds,
        ...existingSiblings
          .map((sibling) => sibling.id)
          .filter((id) => !validSet.has(id)),
      ];

      const now = new Date();

      await ctx.db.transaction(async (tx) => {
        for (let index = 0; index < finalOrderedIds.length; index++) {
          const blockId = finalOrderedIds[index];
          const orderKey = String(index + 1).padStart(6, "0");
          await tx
            .update(blocks)
            .set({
              orderKey,
              parentFolderId: input.parentFolderId,
              ...(folderTabId !== undefined ? { tabId: folderTabId } : {}),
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
      return { reorderedCount: validUniqueIds.length };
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
      let nextTabId = existing.block.tabId;
      if (nextParentFolderId) {
        const [activeParent] = await ctx.db
          .select({ id: blocks.id, tabId: blocks.tabId })
          .from(blocks)
          .where(and(eq(blocks.id, nextParentFolderId), isNull(blocks.deletedAt)))
          .limit(1);
        if (!activeParent) {
          nextParentFolderId = null;
        } else {
          nextTabId = activeParent.tabId;
        }
      }

      const now = new Date();
      const { restored, restoredChildren } = await ctx.db.transaction(async (tx) => {
        const [primary] = await tx
          .update(blocks)
          .set({
            deletedAt: null,
            parentFolderId: nextParentFolderId,
            tabId: nextTabId,
            updatedAt: now,
          })
          .where(eq(blocks.id, existing.block.id))
          .returning();

        let childrenRows: Array<typeof blocks.$inferSelect> = [];
        if (existing.block.type === "FOLDER" && existing.block.deletedAt) {
          childrenRows = await tx
            .update(blocks)
            .set({ deletedAt: null, tabId: primary.tabId, updatedAt: now })
            .where(
              and(
                eq(blocks.parentFolderId, existing.block.id),
                eq(blocks.deletedAt, existing.block.deletedAt)
              )
            )
            .returning();
        }
        return { restored: primary, restoredChildren: childrenRows };
      });

      for (const item of [restored, ...restoredChildren]) {
        if (!item.isHidden && (item.publishAt || item.unpublishAt)) {
          await syncBlockSchedulePurgeJobs({
            blockId: item.id,
            profileId: existing.profileId,
            slug: existing.profileSlug,
            publishAt: item.publishAt,
            unpublishAt: item.unpublishAt,
          });
        }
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
        .returning({
          id: blocks.id,
          thumbnailUploadId: blocks.thumbnailUploadId,
          fileUploadId: blocks.fileUploadId,
        });

      const candidateUploadIds: string[] = [];
      for (const r of removed) {
        await removeBlockSchedulePurgeJobs(r.id);
        if (r.thumbnailUploadId) candidateUploadIds.push(r.thumbnailUploadId);
        if (r.fileUploadId) candidateUploadIds.push(r.fileUploadId);
      }

      if (candidateUploadIds.length > 0) {
        await cleanupUnreferencedUploads({
          db: ctx.db,
          candidateUploadIds,
        });
      }

      return { purgedCount: removed.length };
    }),
});
