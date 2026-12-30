import { TRPCError } from "@trpc/server";
import { and, count, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import type { Database } from "@/db";
import {
  blocks,
  customDomains,
  profiles,
  qrCodes,
  shortLinks,
  uploads,
  workspaces,
} from "@/db/schema";
import {
  buildDynamicQrPublicUrl,
  buildQrSvg,
  evaluateQrContrast,
  renderQrPngBuffer,
  resolveQrLogoDataUri,
} from "@/lib/qr/generator";
import {
  createDefaultQrDesign,
  getQrStyleCatalog,
  migrateQrDesign,
  qrDesignSchema,
} from "@/lib/schemas/growth-tools";
import {
  assertSafeRedirectDestination,
  buildShortLinkPublicUrl,
  generateRandomShortCode,
} from "@/lib/shortlinks/service";
import { cleanupUnreferencedUploads } from "@/lib/storage/cleanup";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";
import { isUnsafeVerdict, scanOutboundUrl } from "@/lib/trust/web-risk";
import { createTRPCRouter, protectedProcedure } from "../init";
import { assertWorkspaceFullAccess, isWorkspaceFullAccess } from "./workspace";

const safeHttpUrlSchema = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((v) => v.startsWith("https://") || v.startsWith("http://"), {
    message: "Destination URL must start with http:// or https://",
  });

const qrTargetInputSchema = z.enum(["PROFILE", "BLOCK", "SHORTLINK", "CUSTOM_URL"]);
const PNG_EXPORT_BOUNDS = getQrStyleCatalog().pngExport;

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code =
    "code" in error && typeof error.code === "string"
      ? error.code
      : "cause" in error &&
          error.cause &&
          typeof error.cause === "object" &&
          "code" in error.cause &&
          typeof error.cause.code === "string"
        ? error.cause.code
        : null;
  return code === "23505";
}

async function assertOwnedQrLogoUpload(
  db: Database,
  workspaceId: string,
  logoUploadId: string | null | undefined
): Promise<void> {
  if (!logoUploadId) return;
  const [upload] = await db
    .select({ id: uploads.id, isPrivate: uploads.isPrivate, status: uploads.status })
    .from(uploads)
    .where(and(eq(uploads.id, logoUploadId), eq(uploads.workspaceId, workspaceId)))
    .limit(1);

  if (!upload || upload.isPrivate || upload.status === "FAILED") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Selected center logo upload is unavailable or does not belong to this workspace.",
    });
  }
}

export const qrRouter = createTRPCRouter({
  catalog: protectedProcedure.query(() => {
    const env = getEnv();
    return {
      styles: getQrStyleCatalog(),
      minContrastRatio: env.QR_MIN_CONTRAST_RATIO,
      maxQrCodes: env.MAX_QR_CODES_PER_WORKSPACE,
    };
  }),

  preview: protectedProcedure
    .input(
      z.object({
        contentUrl: safeHttpUrlSchema,
        design: qrDesignSchema,
      })
    )
    .query(async ({ ctx, input }) => {
      const design = migrateQrDesign(input.design);
      await assertOwnedQrLogoUpload(ctx.db, ctx.workspace.id, design.logoUploadId);
      const logoDataUri = await resolveQrLogoDataUri({
        db: ctx.db,
        workspaceId: ctx.workspace.id,
        logoUploadId: design.logoUploadId,
      });
      return {
        svg: buildQrSvg(input.contentUrl, design, { logoDataUri }),
        contrast: evaluateQrContrast(design),
      };
    }),

  getSvg: protectedProcedure
    .input(z.object({ qrCodeId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [row] = await ctx.db
        .select()
        .from(qrCodes)
        .where(and(eq(qrCodes.id, input.qrCodeId), eq(qrCodes.workspaceId, ctx.workspace.id)))
        .limit(1);

      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: "QR code not found." });
      }

      const design = migrateQrDesign(row.design);
      const encodedUrl =
        row.isDynamic && row.shortCode
          ? buildDynamicQrPublicUrl(row.shortCode)
          : row.destinationUrl;
      const logoDataUri = await resolveQrLogoDataUri({
        db: ctx.db,
        workspaceId: ctx.workspace.id,
        logoUploadId: design.logoUploadId,
      });

      return {
        qrCodeId: row.id,
        svg: buildQrSvg(encodedUrl, design, { logoDataUri }),
      };
    }),

  list: protectedProcedure.query(async ({ ctx }) => {
    const env = getEnv();
    const isFullAccess = isWorkspaceFullAccess(ctx.workspace);
    const rows = await ctx.db
      .select()
      .from(qrCodes)
      .where(eq(qrCodes.workspaceId, ctx.workspace.id))
      .orderBy(desc(qrCodes.createdAt));

    return {
      qrCodes: rows.map((row) => {
        const design = migrateQrDesign(row.design);
        const encodedUrl =
          row.isDynamic && row.shortCode
            ? buildDynamicQrPublicUrl(row.shortCode)
            : row.destinationUrl;
        return {
          ...row,
          scanCount: isFullAccess ? row.scanCount : null,
          design,
          encodedUrl,
          contrast: evaluateQrContrast(design),
        };
      }),
      isLiteMode: !isFullAccess,
      maxQrCodes: env.MAX_QR_CODES_PER_WORKSPACE,
    };
  }),

  create: protectedProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(80),
        isDynamic: z.boolean().default(true),
        targetType: qrTargetInputSchema.default("PROFILE"),
        profileId: z.string().uuid().optional().nullable(),
        blockId: z.string().uuid().optional().nullable(),
        shortLinkId: z.string().uuid().optional().nullable(),
        destinationUrl: safeHttpUrlSchema.optional(),
        design: qrDesignSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Existing dynamic QR codes still scan; reactivate to create new ones."
      );

      const env = getEnv();
      const design = input.design ? migrateQrDesign(input.design) : createDefaultQrDesign();
      const contrast = evaluateQrContrast(design);
      if (!contrast.scannable) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            contrast.warning ??
            `QR contrast must be at least ${env.QR_MIN_CONTRAST_RATIO.toFixed(1)}:1 to scan reliably.`,
        });
      }
      await assertOwnedQrLogoUpload(ctx.db, ctx.workspace.id, design.logoUploadId);

      let resolvedDestinationUrl = input.destinationUrl ?? "";
      let linkedProfileId = input.profileId ?? null;
      let linkedBlockId = input.blockId ?? null;
      let linkedShortLinkId = input.shortLinkId ?? null;

      if (input.targetType === "PROFILE") {
        if (!linkedProfileId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Select a profile for a profile QR code.",
          });
        }
        const [ownedProfile] = await ctx.db
          .select({ id: profiles.id, slug: profiles.slug })
          .from(profiles)
          .where(
            and(
              eq(profiles.id, linkedProfileId),
              eq(profiles.workspaceId, ctx.workspace.id)
            )
          )
          .limit(1);
        if (!ownedProfile) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected profile does not belong to this workspace.",
          });
        }
        resolvedDestinationUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(ownedProfile.slug)}`;
        linkedBlockId = null;
        linkedShortLinkId = null;
      } else if (input.targetType === "BLOCK") {
        if (!linkedBlockId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Select a block for a block QR code.",
          });
        }
        const [ownedBlock] = await ctx.db
          .select({
            block: blocks,
            profileId: profiles.id,
            profileSlug: profiles.slug,
          })
          .from(blocks)
          .innerJoin(profiles, eq(profiles.id, blocks.profileId))
          .where(
            and(
              eq(blocks.id, linkedBlockId),
              eq(profiles.workspaceId, ctx.workspace.id),
              isNull(blocks.deletedAt)
            )
          )
          .limit(1);
        if (!ownedBlock) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected block was not found in this workspace.",
          });
        }
        linkedProfileId = ownedBlock.profileId;
        linkedShortLinkId = null;
        const profileUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(ownedBlock.profileSlug)}`;
        const canDirectLink =
          !ownedBlock.block.gateConfig &&
          ownedBlock.block.url &&
          (ownedBlock.block.url.startsWith("https://") ||
            ownedBlock.block.url.startsWith("http://"));
        resolvedDestinationUrl = canDirectLink ? ownedBlock.block.url! : profileUrl;
      } else if (input.targetType === "SHORTLINK") {
        if (!linkedShortLinkId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Select a shortlink for a shortlink QR code.",
          });
        }
        const [ownedLink] = await ctx.db
          .select({
            link: shortLinks,
            domain: customDomains,
          })
          .from(shortLinks)
          .leftJoin(customDomains, eq(customDomains.id, shortLinks.domainId))
          .where(
            and(
              eq(shortLinks.id, linkedShortLinkId),
              eq(shortLinks.workspaceId, ctx.workspace.id)
            )
          )
          .limit(1);
        if (!ownedLink) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected shortlink does not belong to this workspace.",
          });
        }
        const activeCustomHost =
          ownedLink.domain?.status === "ACTIVE" && ctx.workspace.plan === "PRO"
            ? ownedLink.domain.hostname
            : null;
        resolvedDestinationUrl = buildShortLinkPublicUrl(ownedLink.link.code, activeCustomHost);
        linkedProfileId = linkedProfileId ?? ownedLink.link.profileId;
        linkedBlockId = null;
      } else {
        if (!resolvedDestinationUrl) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Enter a valid destination URL.",
          });
        }
        linkedBlockId = null;
        linkedShortLinkId = null;
        if (linkedProfileId) {
          const [ownedProfile] = await ctx.db
            .select({ id: profiles.id })
            .from(profiles)
            .where(
              and(
                eq(profiles.id, linkedProfileId),
                eq(profiles.workspaceId, ctx.workspace.id)
              )
            )
            .limit(1);
          if (!ownedProfile) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Selected profile does not belong to this workspace.",
            });
          }
        }
        try {
          await assertSafeRedirectDestination({
            destinationUrl: resolvedDestinationUrl,
            title: input.name,
            db: ctx.db,
          });
        } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: error instanceof Error ? error.message : "Destination URL is not permitted.",
          });
        }
        const scan = await scanOutboundUrl(resolvedDestinationUrl, { db: ctx.db });
        const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", ctx.db);
        if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This destination URL was flagged as unsafe (${scan.verdict}) and cannot be encoded.`,
          });
        }
      }

      const maxAttempts = input.isDynamic ? env.SHORTLINK_CODE_GEN_MAX_ATTEMPTS : 1;
      let created: typeof qrCodes.$inferSelect | null = null;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const candidateShortCode = input.isDynamic
          ? generateRandomShortCode(
              attempt === 0
                ? env.SHORTLINK_DEFAULT_CODE_LENGTH
                : Math.min(env.SHORTLINK_CODE_MAX_LENGTH, env.SHORTLINK_DEFAULT_CODE_LENGTH + attempt)
            )
          : null;

        try {
          created = await ctx.db.transaction(async (tx) => {
            await tx
              .select({ id: workspaces.id })
              .from(workspaces)
              .where(eq(workspaces.id, ctx.workspace.id))
              .for("update");

            const [countRow] = await tx
              .select({ total: count() })
              .from(qrCodes)
              .where(eq(qrCodes.workspaceId, ctx.workspace.id));

            if (Number(countRow?.total ?? 0) >= env.MAX_QR_CODES_PER_WORKSPACE) {
              throw new TRPCError({
                code: "FORBIDDEN",
                message: `Workspaces support up to ${env.MAX_QR_CODES_PER_WORKSPACE} saved QR codes.`,
              });
            }

            if (candidateShortCode) {
              const [dup] = await tx
                .select({ id: qrCodes.id })
                .from(qrCodes)
                .where(eq(qrCodes.shortCode, candidateShortCode))
                .limit(1);
              if (dup) {
                throw new TRPCError({
                  code: "CONFLICT",
                  message: "QR short code collision.",
                });
              }
            }

            const [row] = await tx
              .insert(qrCodes)
              .values({
                workspaceId: ctx.workspace.id,
                profileId: linkedProfileId,
                blockId: linkedBlockId,
                shortLinkId: linkedShortLinkId,
                name: input.name,
                isDynamic: input.isDynamic,
                shortCode: candidateShortCode,
                targetType: input.targetType,
                destinationUrl: resolvedDestinationUrl,
                design,
              })
              .returning();
            return row;
          });
          break;
        } catch (error) {
          const isCollision =
            (error instanceof TRPCError && error.code === "CONFLICT") ||
            isUniqueViolation(error);
          if (isCollision && input.isDynamic && attempt < maxAttempts - 1) {
            continue;
          }
          throw error;
        }
      }

      if (!created) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Could not allocate a unique dynamic QR code. Please try again.",
        });
      }

      const encodedUrl =
        created.isDynamic && created.shortCode
          ? buildDynamicQrPublicUrl(created.shortCode)
          : created.destinationUrl;
      const logoDataUri = await resolveQrLogoDataUri({
        db: ctx.db,
        workspaceId: ctx.workspace.id,
        logoUploadId: design.logoUploadId,
      });

      return {
        ...created,
        design,
        encodedUrl,
        contrast,
        svgPreview: buildQrSvg(encodedUrl, design, { logoDataUri }),
      };
    }),

  update: protectedProcedure
    .input(
      z.object({
        qrCodeId: z.string().uuid(),
        name: z.string().trim().min(1).max(80).optional(),
        targetType: qrTargetInputSchema.optional(),
        profileId: z.string().uuid().optional().nullable(),
        blockId: z.string().uuid().optional().nullable(),
        shortLinkId: z.string().uuid().optional().nullable(),
        destinationUrl: safeHttpUrlSchema.optional(),
        design: qrDesignSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to edit QR codes."
      );

      const [existing] = await ctx.db
        .select()
        .from(qrCodes)
        .where(
          and(eq(qrCodes.id, input.qrCodeId), eq(qrCodes.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "QR code not found." });
      }

      const attemptingRetarget =
        input.destinationUrl !== undefined ||
        input.targetType !== undefined ||
        input.shortLinkId !== undefined ||
        input.blockId !== undefined;

      if (!existing.isDynamic && attemptingRetarget) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Static QR codes cannot change destination after creation. Create a Dynamic QR instead.",
        });
      }

      const env = getEnv();
      const existingDesign = migrateQrDesign(existing.design);
      const nextDesign = input.design ? migrateQrDesign(input.design) : existingDesign;
      const contrast = evaluateQrContrast(nextDesign);
      if (!contrast.scannable) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            contrast.warning ??
            `QR contrast must be at least ${env.QR_MIN_CONTRAST_RATIO.toFixed(1)}:1 to scan reliably.`,
        });
      }
      if (nextDesign.logoUploadId !== existingDesign.logoUploadId) {
        await assertOwnedQrLogoUpload(ctx.db, ctx.workspace.id, nextDesign.logoUploadId);
      }

      const nextTargetType = input.targetType ?? existing.targetType;
      let nextDestinationUrl = input.destinationUrl ?? existing.destinationUrl;
      let nextProfileId =
        input.profileId !== undefined ? input.profileId : existing.profileId;
      let nextBlockId =
        input.blockId !== undefined ? input.blockId : existing.blockId;
      let nextShortLinkId =
        input.shortLinkId !== undefined ? input.shortLinkId : existing.shortLinkId;

      if (nextTargetType === "PROFILE") {
        if (!nextProfileId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Select a profile for a profile QR code.",
          });
        }
        const [ownedProfile] = await ctx.db
          .select({ id: profiles.id, slug: profiles.slug })
          .from(profiles)
          .where(
            and(
              eq(profiles.id, nextProfileId),
              eq(profiles.workspaceId, ctx.workspace.id)
            )
          )
          .limit(1);
        if (!ownedProfile) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected profile does not belong to this workspace.",
          });
        }
        nextDestinationUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(ownedProfile.slug)}`;
        nextBlockId = null;
        nextShortLinkId = null;
      } else if (nextTargetType === "BLOCK") {
        if (!nextBlockId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Select a block for a block QR code.",
          });
        }
        const [ownedBlock] = await ctx.db
          .select({
            block: blocks,
            profileId: profiles.id,
            profileSlug: profiles.slug,
          })
          .from(blocks)
          .innerJoin(profiles, eq(profiles.id, blocks.profileId))
          .where(
            and(
              eq(blocks.id, nextBlockId),
              eq(profiles.workspaceId, ctx.workspace.id),
              isNull(blocks.deletedAt)
            )
          )
          .limit(1);
        if (!ownedBlock) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected block was not found in this workspace.",
          });
        }
        nextProfileId = ownedBlock.profileId;
        nextShortLinkId = null;
        const profileUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(ownedBlock.profileSlug)}`;
        const canDirectLink =
          !ownedBlock.block.gateConfig &&
          ownedBlock.block.url &&
          (ownedBlock.block.url.startsWith("https://") ||
            ownedBlock.block.url.startsWith("http://"));
        nextDestinationUrl = canDirectLink ? ownedBlock.block.url! : profileUrl;
      } else if (nextTargetType === "SHORTLINK") {
        if (!nextShortLinkId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Select a shortlink for a shortlink QR code.",
          });
        }
        const [ownedLink] = await ctx.db
          .select({
            link: shortLinks,
            domain: customDomains,
          })
          .from(shortLinks)
          .leftJoin(customDomains, eq(customDomains.id, shortLinks.domainId))
          .where(
            and(
              eq(shortLinks.id, nextShortLinkId),
              eq(shortLinks.workspaceId, ctx.workspace.id)
            )
          )
          .limit(1);
        if (!ownedLink) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected shortlink does not belong to this workspace.",
          });
        }
        const activeCustomHost =
          ownedLink.domain?.status === "ACTIVE" && ctx.workspace.plan === "PRO"
            ? ownedLink.domain.hostname
            : null;
        nextDestinationUrl = buildShortLinkPublicUrl(ownedLink.link.code, activeCustomHost);
        nextProfileId = nextProfileId ?? ownedLink.link.profileId;
        nextBlockId = null;
      } else {
        // CUSTOM_URL
        if (!nextDestinationUrl) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Enter a valid destination URL.",
          });
        }
        nextBlockId = null;
        nextShortLinkId = null;
        if (nextProfileId) {
          const [ownedProfile] = await ctx.db
            .select({ id: profiles.id })
            .from(profiles)
            .where(
              and(
                eq(profiles.id, nextProfileId),
                eq(profiles.workspaceId, ctx.workspace.id)
              )
            )
            .limit(1);
          if (!ownedProfile) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Selected profile does not belong to this workspace.",
            });
          }
        }
        const needsDestinationCheck =
          input.destinationUrl !== undefined ||
          existing.targetType !== "CUSTOM_URL" ||
          input.name !== undefined;
        if (needsDestinationCheck) {
          try {
            await assertSafeRedirectDestination({
              destinationUrl: nextDestinationUrl,
              title: input.name ?? existing.name,
              db: ctx.db,
            });
          } catch (error) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                error instanceof Error ? error.message : "Destination URL is not permitted.",
            });
          }
        }
        if (
          input.destinationUrl !== undefined &&
          (input.destinationUrl !== existing.destinationUrl || existing.targetType !== "CUSTOM_URL")
        ) {
          const scan = await scanOutboundUrl(nextDestinationUrl, { db: ctx.db });
          const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", ctx.db);
          if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `This destination URL was flagged as unsafe (${scan.verdict}) and cannot be saved.`,
            });
          }
        }
      }

      const [updated] = await ctx.db
        .update(qrCodes)
        .set({
          name: input.name ?? existing.name,
          targetType: nextTargetType,
          profileId: nextProfileId,
          blockId: nextBlockId,
          shortLinkId: nextShortLinkId,
          destinationUrl: nextDestinationUrl,
          design: nextDesign,
          updatedAt: new Date(),
        })
        .where(eq(qrCodes.id, existing.id))
        .returning();

      if (
        existingDesign.logoUploadId &&
        existingDesign.logoUploadId !== nextDesign.logoUploadId
      ) {
        await cleanupUnreferencedUploads({
          db: ctx.db,
          candidateUploadIds: [existingDesign.logoUploadId],
        }).catch(() => undefined);
      }

      const encodedUrl =
        updated.isDynamic && updated.shortCode
          ? buildDynamicQrPublicUrl(updated.shortCode)
          : updated.destinationUrl;
      const logoDataUri = await resolveQrLogoDataUri({
        db: ctx.db,
        workspaceId: ctx.workspace.id,
        logoUploadId: nextDesign.logoUploadId,
      });

      return {
        ...updated,
        design: nextDesign,
        encodedUrl,
        contrast,
        svgPreview: buildQrSvg(encodedUrl, nextDesign, { logoDataUri }),
      };
    }),

  exportAsset: protectedProcedure
    .input(
      z.object({
        qrCodeId: z.string().uuid(),
        format: z.enum(["svg", "png"]),
        width: z
          .number()
          .int()
          .min(PNG_EXPORT_BOUNDS.minWidth)
          .max(PNG_EXPORT_BOUNDS.maxWidth)
          .default(PNG_EXPORT_BOUNDS.defaultWidth),
      })
    )
    .query(async ({ ctx, input }) => {
      const [row] = await ctx.db
        .select()
        .from(qrCodes)
        .where(
          and(eq(qrCodes.id, input.qrCodeId), eq(qrCodes.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: "QR code not found." });
      }

      const design = migrateQrDesign(row.design);
      const encodedUrl =
        row.isDynamic && row.shortCode
          ? buildDynamicQrPublicUrl(row.shortCode)
          : row.destinationUrl;
      const logoDataUri = await resolveQrLogoDataUri({
        db: ctx.db,
        workspaceId: ctx.workspace.id,
        logoUploadId: design.logoUploadId,
      });
      const safeName =
        row.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "") || "qr-code";

      if (input.format === "svg") {
        return {
          filename: `${safeName}.svg`,
          mime: "image/svg+xml",
          encoding: "utf-8" as const,
          content: buildQrSvg(encodedUrl, design, { logoDataUri }),
        };
      }

      const pngBuf = await renderQrPngBuffer(encodedUrl, design, {
        width: input.width,
        logoDataUri,
      });
      return {
        filename: `${safeName}.png`,
        mime: "image/png",
        encoding: "base64" as const,
        content: pngBuf.toString("base64"),
      };
    }),

  delete: protectedProcedure
    .input(z.object({ qrCodeId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to delete QR codes."
      );

      const [deleted] = await ctx.db
        .delete(qrCodes)
        .where(
          and(eq(qrCodes.id, input.qrCodeId), eq(qrCodes.workspaceId, ctx.workspace.id))
        )
        .returning({ id: qrCodes.id, design: qrCodes.design });

      if (!deleted) {
        throw new TRPCError({ code: "NOT_FOUND", message: "QR code not found." });
      }

      const logoId = migrateQrDesign(deleted.design).logoUploadId;
      if (logoId) {
        await cleanupUnreferencedUploads({
          db: ctx.db,
          candidateUploadIds: [logoId],
        }).catch(() => undefined);
      }

      return { deletedId: deleted.id };
    }),
});
