import { TRPCError } from "@trpc/server";
import { and, count, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { customDomains, profiles, shortLinks, workspaces } from "@/db/schema";
import {
  assertSafeRedirectDestination,
  buildShortLinkPublicUrl,
  generateRandomShortCode,
  getDomainHostnameMap,
  normalizeAndValidateShortCode,
} from "@/lib/shortlinks/service";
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

export const shortlinkRouter = createTRPCRouter({
  list: protectedProcedure.query(async ({ ctx }) => {
    const env = getEnv();
    const isFullAccess = isWorkspaceFullAccess(ctx.workspace);
    const [rows, domainHostMap] = await Promise.all([
      ctx.db
        .select()
        .from(shortLinks)
        .where(eq(shortLinks.workspaceId, ctx.workspace.id))
        .orderBy(desc(shortLinks.createdAt)),
      getDomainHostnameMap(ctx.db, ctx.workspace.id),
    ]);

    return {
      shortLinks: rows.map((row) => {
        const hostname = row.domainId ? (domainHostMap.get(row.domainId) ?? null) : null;
        return {
          ...row,
          clickCount: isFullAccess ? row.clickCount : null,
          domainHostname: hostname,
          publicUrl: buildShortLinkPublicUrl(row.code, hostname),
        };
      }),
      isLiteMode: !isFullAccess,
      maxShortLinks: env.MAX_SHORTLINKS_PER_WORKSPACE,
    };
  }),

  create: protectedProcedure
    .input(
      z.object({
        title: z.string().trim().max(120).default(""),
        destinationUrl: safeHttpUrlSchema,
        code: z.string().trim().max(64).optional(),
        profileId: z.string().uuid().optional().nullable(),
        domainId: z.string().uuid().optional().nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Existing shortlinks still redirect; reactivate to create new ones."
      );

      const env = getEnv();
      let domainHostname: string | null = null;
      if (input.domainId) {
        if (ctx.workspace.plan !== "PRO") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Branded custom shortlink domains require the Pro plan.",
          });
        }
        const [ownedDomain] = await ctx.db
          .select()
          .from(customDomains)
          .where(
            and(
              eq(customDomains.id, input.domainId),
              eq(customDomains.workspaceId, ctx.workspace.id)
            )
          )
          .limit(1);
        if (!ownedDomain || ownedDomain.targetType !== "SHORTLINK") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Selected custom domain is not configured as a shortlink domain.",
          });
        }
        if (ownedDomain.status !== "ACTIVE") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Wait for this custom shortlink domain to finish DNS/SSL verification before creating links on it.",
          });
        }
        domainHostname = ownedDomain.hostname.toLowerCase();
      }

      if (input.profileId) {
        const [ownedProfile] = await ctx.db
          .select({ id: profiles.id })
          .from(profiles)
          .where(
            and(
              eq(profiles.id, input.profileId),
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
          destinationUrl: input.destinationUrl,
          title: input.title,
          db: ctx.db,
        });
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Destination URL is not permitted.",
        });
      }

      // Mandatory Google Web Risk check on destination URL
      const scan = await scanOutboundUrl(input.destinationUrl, { db: ctx.db });
      const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", ctx.db);
      if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `This destination URL was flagged as unsafe (${scan.verdict}) and cannot be shortened.`,
        });
      }

      const requestedCustomCode = input.code?.trim() ? input.code.trim() : null;
      let validatedCustomCode: string | null = null;
      if (requestedCustomCode) {
        try {
          validatedCustomCode = await normalizeAndValidateShortCode(requestedCustomCode, {
            db: ctx.db,
            checkReserved: !input.domainId,
          });
        } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: error instanceof Error ? error.message : "Invalid short code.",
          });
        }
      }

      const maxAttempts = validatedCustomCode ? 1 : env.SHORTLINK_CODE_GEN_MAX_ATTEMPTS;
      let created: typeof shortLinks.$inferSelect | null = null;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const candidateCode =
          validatedCustomCode ??
          generateRandomShortCode(
            attempt === 0
              ? env.SHORTLINK_DEFAULT_CODE_LENGTH
              : Math.min(env.SHORTLINK_CODE_MAX_LENGTH, env.SHORTLINK_DEFAULT_CODE_LENGTH + attempt)
          );

        try {
          created = await ctx.db.transaction(async (tx) => {
            await tx
              .select({ id: workspaces.id })
              .from(workspaces)
              .where(eq(workspaces.id, ctx.workspace.id))
              .for("update");

            const [countRow] = await tx
              .select({ total: count() })
              .from(shortLinks)
              .where(eq(shortLinks.workspaceId, ctx.workspace.id));

            if (Number(countRow?.total ?? 0) >= env.MAX_SHORTLINKS_PER_WORKSPACE) {
              throw new TRPCError({
                code: "FORBIDDEN",
                message: `Workspaces support up to ${env.MAX_SHORTLINKS_PER_WORKSPACE} shortlinks.`,
              });
            }

            const conflictCond = input.domainId
              ? and(eq(shortLinks.domainId, input.domainId), eq(shortLinks.code, candidateCode))
              : and(isNull(shortLinks.domainId), eq(shortLinks.code, candidateCode));

            const [existing] = await tx
              .select({ id: shortLinks.id })
              .from(shortLinks)
              .where(conflictCond)
              .limit(1);

            if (existing) {
              throw new TRPCError({
                code: "CONFLICT",
                message: "That short code is already in use.",
              });
            }

            const [row] = await tx
              .insert(shortLinks)
              .values({
                workspaceId: ctx.workspace.id,
                profileId: input.profileId ?? null,
                domainId: input.domainId ?? null,
                code: candidateCode,
                title: input.title || candidateCode,
                destinationUrl: input.destinationUrl,
                lastVerdict: scan.verdict,
                isActive: true,
              })
              .returning();
            return row;
          });
          break;
        } catch (error) {
          const isCodeCollision =
            (error instanceof TRPCError && error.code === "CONFLICT") ||
            isUniqueViolation(error);
          if (isCodeCollision && !validatedCustomCode && attempt < maxAttempts - 1) {
            continue;
          }
          if (isCodeCollision) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "That short code is already in use.",
            });
          }
          throw error;
        }
      }

      if (!created) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Could not generate a unique shortlink code. Please try again.",
        });
      }

      return {
        ...created,
        domainHostname,
        publicUrl: buildShortLinkPublicUrl(created.code, domainHostname),
      };
    }),

  update: protectedProcedure
    .input(
      z.object({
        shortLinkId: z.string().uuid(),
        title: z.string().trim().max(120).optional(),
        destinationUrl: safeHttpUrlSchema.optional(),
        isActive: z.boolean().optional(),
        profileId: z.string().uuid().optional().nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to edit shortlinks."
      );

      const [existing] = await ctx.db
        .select()
        .from(shortLinks)
        .where(
          and(
            eq(shortLinks.id, input.shortLinkId),
            eq(shortLinks.workspaceId, ctx.workspace.id)
          )
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Shortlink not found." });
      }

      if (input.profileId) {
        const [ownedProfile] = await ctx.db
          .select({ id: profiles.id })
          .from(profiles)
          .where(
            and(
              eq(profiles.id, input.profileId),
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

      const nextTitle = input.title !== undefined ? input.title : existing.title;
      const nextDestination = input.destinationUrl ?? existing.destinationUrl;
      if (input.destinationUrl !== undefined || input.title !== undefined) {
        try {
          await assertSafeRedirectDestination({
            destinationUrl: nextDestination,
            title: nextTitle,
            db: ctx.db,
          });
        } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: error instanceof Error ? error.message : "Destination URL is not permitted.",
          });
        }
      }

      let nextVerdict = existing.lastVerdict;
      if (input.destinationUrl && input.destinationUrl !== existing.destinationUrl) {
        const scan = await scanOutboundUrl(input.destinationUrl, { db: ctx.db });
        const enforceWebRisk = await isFeatureEnabled("web_risk_enforce_block", ctx.db);
        if (enforceWebRisk && isUnsafeVerdict(scan.verdict)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This destination URL was flagged as unsafe (${scan.verdict}) and cannot be saved.`,
          });
        }
        nextVerdict = scan.verdict;
      }

      const [updated] = await ctx.db
        .update(shortLinks)
        .set({
          title: nextTitle,
          destinationUrl: nextDestination,
          isActive: input.isActive !== undefined ? input.isActive : existing.isActive,
          profileId: input.profileId !== undefined ? input.profileId : existing.profileId,
          lastVerdict: nextVerdict,
          updatedAt: new Date(),
        })
        .where(eq(shortLinks.id, existing.id))
        .returning();

      const domainHostMap = await getDomainHostnameMap(ctx.db, ctx.workspace.id);
      const hostname = updated.domainId ? (domainHostMap.get(updated.domainId) ?? null) : null;

      return {
        ...updated,
        domainHostname: hostname,
        publicUrl: buildShortLinkPublicUrl(updated.code, hostname),
      };
    }),

  delete: protectedProcedure
    .input(z.object({ shortLinkId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to delete shortlinks."
      );

      const [deleted] = await ctx.db
        .delete(shortLinks)
        .where(
          and(
            eq(shortLinks.id, input.shortLinkId),
            eq(shortLinks.workspaceId, ctx.workspace.id)
          )
        )
        .returning({ id: shortLinks.id });

      if (!deleted) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Shortlink not found." });
      }
      return { deletedId: deleted.id };
    }),
});
