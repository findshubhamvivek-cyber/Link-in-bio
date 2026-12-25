import { TRPCError } from "@trpc/server";
import { and, count, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { profiles, qrCodes, shortLinks } from "@/db/schema";
import {
  buildDynamicQrPublicUrl,
  buildQrSvg,
  evaluateQrContrast,
  renderQrPngBuffer,
} from "@/lib/qr/generator";
import {
  createDefaultQrDesign,
  getQrStyleCatalog,
  migrateQrDesign,
  qrDesignSchema,
} from "@/lib/schemas/growth-tools";
import { generateRandomShortCode } from "@/lib/shortlinks/service";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";
import { isUnsafeVerdict, scanOutboundUrl } from "@/lib/trust/web-risk";
import { createTRPCRouter, protectedProcedure } from "../init";
import { assertWorkspaceFullAccess } from "./workspace";

const safeHttpUrlSchema = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((v) => v.startsWith("https://") || v.startsWith("http://"), {
    message: "Destination URL must start with http:// or https://",
  });

const qrTargetInputSchema = z.enum(["PROFILE", "BLOCK", "SHORTLINK", "CUSTOM_URL"]);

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
    .query(({ input }) => {
      const design = migrateQrDesign(input.design);
      return {
        svg: buildQrSvg(input.contentUrl, design),
        contrast: evaluateQrContrast(design),
      };
    }),

  list: protectedProcedure.query(async ({ ctx }) => {
    const env = getEnv();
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
          design,
          encodedUrl,
          contrast: evaluateQrContrast(design),
          svgPreview: buildQrSvg(encodedUrl, design),
        };
      }),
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
      const [countRow] = await ctx.db
        .select({ total: count() })
        .from(qrCodes)
        .where(eq(qrCodes.workspaceId, ctx.workspace.id));

      if (Number(countRow?.total ?? 0) >= env.MAX_QR_CODES_PER_WORKSPACE) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `Workspaces support up to ${env.MAX_QR_CODES_PER_WORKSPACE} saved QR codes.`,
        });
      }

      let resolvedDestinationUrl = input.destinationUrl ?? "";
      let linkedProfileId = input.profileId ?? null;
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
        linkedShortLinkId = null;
      } else if (input.targetType === "SHORTLINK") {
        if (!linkedShortLinkId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Select a shortlink for a shortlink QR code.",
          });
        }
        const [ownedLink] = await ctx.db
          .select()
          .from(shortLinks)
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
        resolvedDestinationUrl = ownedLink.destinationUrl;
        linkedProfileId = linkedProfileId ?? ownedLink.profileId;
      } else {
        if (!resolvedDestinationUrl) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Enter a valid destination URL.",
          });
        }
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
        const scan = await scanOutboundUrl(resolvedDestinationUrl, { db: ctx.db });
        const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", ctx.db);
        if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This destination URL was flagged as unsafe (${scan.verdict}) and cannot be encoded.`,
          });
        }
      }

      let shortCode: string | null = null;
      if (input.isDynamic) {
        shortCode = generateRandomShortCode(7);
        for (let attempt = 0; attempt < 5; attempt++) {
          const [dup] = await ctx.db
            .select({ id: qrCodes.id })
            .from(qrCodes)
            .where(eq(qrCodes.shortCode, shortCode))
            .limit(1);
          if (!dup) break;
          shortCode = generateRandomShortCode(8);
        }
      }

      const design = input.design ? migrateQrDesign(input.design) : createDefaultQrDesign();

      const [created] = await ctx.db
        .insert(qrCodes)
        .values({
          workspaceId: ctx.workspace.id,
          profileId: linkedProfileId,
          shortLinkId: linkedShortLinkId,
          name: input.name,
          isDynamic: input.isDynamic,
          shortCode,
          targetType: input.targetType,
          destinationUrl: resolvedDestinationUrl,
          design,
        })
        .returning();

      const encodedUrl =
        created.isDynamic && created.shortCode
          ? buildDynamicQrPublicUrl(created.shortCode)
          : created.destinationUrl;

      return {
        ...created,
        design,
        encodedUrl,
        contrast: evaluateQrContrast(design),
        svgPreview: buildQrSvg(encodedUrl, design),
      };
    }),

  update: protectedProcedure
    .input(
      z.object({
        qrCodeId: z.string().uuid(),
        name: z.string().trim().min(1).max(80).optional(),
        targetType: qrTargetInputSchema.optional(),
        profileId: z.string().uuid().optional().nullable(),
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
        input.shortLinkId !== undefined;

      if (!existing.isDynamic && attemptingRetarget) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Static QR codes cannot change destination after creation. Create a Dynamic QR instead.",
        });
      }

      const nextTargetType = input.targetType ?? existing.targetType;
      let nextDestinationUrl = input.destinationUrl ?? existing.destinationUrl;
      const nextProfileId =
        input.profileId !== undefined ? input.profileId : existing.profileId;
      let nextShortLinkId =
        input.shortLinkId !== undefined ? input.shortLinkId : existing.shortLinkId;

      const env = getEnv();
      if (nextTargetType === "PROFILE" && nextProfileId) {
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
        nextShortLinkId = null;
      } else if (nextTargetType === "SHORTLINK" && nextShortLinkId) {
        const [ownedLink] = await ctx.db
          .select()
          .from(shortLinks)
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
        nextDestinationUrl = ownedLink.destinationUrl;
      } else if (input.destinationUrl && input.destinationUrl !== existing.destinationUrl) {
        const scan = await scanOutboundUrl(input.destinationUrl, { db: ctx.db });
        const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", ctx.db);
        if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This destination URL was flagged as unsafe (${scan.verdict}) and cannot be saved.`,
          });
        }
      }

      const nextDesign = input.design
        ? migrateQrDesign(input.design)
        : migrateQrDesign(existing.design);

      const [updated] = await ctx.db
        .update(qrCodes)
        .set({
          name: input.name ?? existing.name,
          targetType: nextTargetType,
          profileId: nextProfileId,
          shortLinkId: nextShortLinkId,
          destinationUrl: nextDestinationUrl,
          design: nextDesign,
          updatedAt: new Date(),
        })
        .where(eq(qrCodes.id, existing.id))
        .returning();

      const encodedUrl =
        updated.isDynamic && updated.shortCode
          ? buildDynamicQrPublicUrl(updated.shortCode)
          : updated.destinationUrl;

      return {
        ...updated,
        design: nextDesign,
        encodedUrl,
        contrast: evaluateQrContrast(nextDesign),
        svgPreview: buildQrSvg(encodedUrl, nextDesign),
      };
    }),

  exportAsset: protectedProcedure
    .input(
      z.object({
        qrCodeId: z.string().uuid(),
        format: z.enum(["svg", "png"]),
        width: z.number().int().min(256).max(2048).default(1024),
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
      const safeName = row.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "qr-code";

      if (input.format === "svg") {
        return {
          filename: `${safeName}.svg`,
          mime: "image/svg+xml",
          encoding: "utf-8" as const,
          content: buildQrSvg(encodedUrl, design),
        };
      }

      const pngBuf = await renderQrPngBuffer(encodedUrl, design, { width: input.width });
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
        .returning({ id: qrCodes.id });

      if (!deleted) {
        throw new TRPCError({ code: "NOT_FOUND", message: "QR code not found." });
      }
      return { deletedId: deleted.id };
    }),
});
