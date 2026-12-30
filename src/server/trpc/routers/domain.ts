import { TRPCError } from "@trpc/server";
import { and, count, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { customDomains, profiles, workspaces } from "@/db/schema";
import { markDomainDirty } from "@/lib/cache/purge-batcher";
import {
  createCloudflareCustomHostname,
  deleteCloudflareCustomHostname,
  getCnameTargetHost,
  invalidateCustomDomainCache,
  isCloudflareSaasConfigured,
  normalizeAndValidateHostname,
  syncCustomDomainStatus,
} from "@/lib/domains/cloudflare-saas";
import { logger } from "@/lib/logger";
import { createTRPCRouter, protectedProcedure } from "../init";
import { assertWorkspaceFullAccess } from "./workspace";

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

export const domainRouter = createTRPCRouter({
  list: protectedProcedure.query(async ({ ctx }) => {
    const env = getEnv();
    const rows = await ctx.db
      .select()
      .from(customDomains)
      .where(eq(customDomains.workspaceId, ctx.workspace.id))
      .orderBy(desc(customDomains.createdAt));

    return {
      domains: rows,
      cnameTarget: getCnameTargetHost(),
      maxDomains: env.MAX_CUSTOM_DOMAINS_PRO,
      isProPlan: ctx.workspace.plan === "PRO",
      cloudflareConfigured: isCloudflareSaasConfigured(),
    };
  }),

  create: protectedProcedure
    .input(
      z.object({
        hostname: z.string().trim().min(4).max(253),
        targetType: z.enum(["PROFILE", "SHORTLINK"]).default("PROFILE"),
        profileId: z.string().uuid().optional().nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your Pro plan to add custom domains."
      );

      if (ctx.workspace.plan !== "PRO") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Custom domains require the Pro plan. Upgrade to connect your own domain.",
        });
      }

      const env = getEnv();
      const [countRow] = await ctx.db
        .select({ total: count() })
        .from(customDomains)
        .where(eq(customDomains.workspaceId, ctx.workspace.id));

      if (Number(countRow?.total ?? 0) >= env.MAX_CUSTOM_DOMAINS_PRO) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `Pro workspaces support up to ${env.MAX_CUSTOM_DOMAINS_PRO} custom domains.`,
        });
      }

      let normalizedHost: string;
      try {
        normalizedHost = normalizeAndValidateHostname(input.hostname);
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Invalid hostname.",
        });
      }

      const [existing] = await ctx.db
        .select({ id: customDomains.id })
        .from(customDomains)
        .where(eq(customDomains.hostname, normalizedHost))
        .limit(1);

      if (existing) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This domain is already connected to a workspace.",
        });
      }

      let targetProfileId: string | null = input.profileId ?? null;
      if (input.targetType === "PROFILE" && !targetProfileId) {
        const [firstProfile] = await ctx.db
          .select({ id: profiles.id })
          .from(profiles)
          .where(eq(profiles.workspaceId, ctx.workspace.id))
          .limit(1);
        targetProfileId = firstProfile?.id ?? null;
      }

      if (targetProfileId) {
        const [ownedProfile] = await ctx.db
          .select({ id: profiles.id })
          .from(profiles)
          .where(
            and(
              eq(profiles.id, targetProfileId),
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

      let cfResult;
      try {
        cfResult = await createCloudflareCustomHostname(normalizedHost);
      } catch (error) {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message:
            error instanceof Error
              ? `Cloudflare rejected domain setup: ${error.message}`
              : "Could not register custom hostname with Cloudflare.",
        });
      }

      const now = new Date();
      let created: typeof customDomains.$inferSelect;
      try {
        created = await ctx.db.transaction(async (tx) => {
          const [lockedWs] = await tx
            .select({ id: workspaces.id, plan: workspaces.plan })
            .from(workspaces)
            .where(eq(workspaces.id, ctx.workspace.id))
            .for("update");

          if (!lockedWs || lockedWs.plan !== "PRO") {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "Custom domains require the Pro plan.",
            });
          }

          const [lockedCount] = await tx
            .select({ total: count() })
            .from(customDomains)
            .where(eq(customDomains.workspaceId, ctx.workspace.id));

          if (Number(lockedCount?.total ?? 0) >= env.MAX_CUSTOM_DOMAINS_PRO) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: `Pro workspaces support up to ${env.MAX_CUSTOM_DOMAINS_PRO} custom domains.`,
            });
          }

          const [dup] = await tx
            .select({ id: customDomains.id })
            .from(customDomains)
            .where(eq(customDomains.hostname, normalizedHost))
            .limit(1);

          if (dup) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "This domain is already connected to a workspace.",
            });
          }

          const [row] = await tx
            .insert(customDomains)
            .values({
              workspaceId: ctx.workspace.id,
              profileId: targetProfileId,
              hostname: normalizedHost,
              targetType: input.targetType,
              status: cfResult.status,
              sslStatus: cfResult.sslStatus,
              cfHostnameId: cfResult.cfHostnameId,
              txtName: cfResult.txtName,
              txtValue: cfResult.txtValue,
              cnameTarget: getCnameTargetHost(),
              lastCheckedAt: now,
              verifiedAt: cfResult.status === "ACTIVE" ? now : null,
              lastError: cfResult.lastError,
            })
            .returning();
          return row;
        });
      } catch (error) {
        if (cfResult.cfHostnameId) {
          await deleteCloudflareCustomHostname(cfResult.cfHostnameId).catch((cleanupErr) => {
            logger.warn(
              { err: cleanupErr, cfHostnameId: cfResult.cfHostnameId, hostname: normalizedHost },
              "Failed to roll back Cloudflare custom hostname after DB insert failure"
            );
          });
        }
        if (error instanceof TRPCError) throw error;
        if (isUniqueViolation(error)) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This domain is already connected to a workspace.",
          });
        }
        throw error;
      }

      await invalidateCustomDomainCache(created.hostname);
      return created;
    }),

  verify: protectedProcedure
    .input(z.object({ domainId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your Pro plan to verify custom domains."
      );

      if (ctx.workspace.plan !== "PRO") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Custom domains require the Pro plan. Upgrade to verify your domain.",
        });
      }

      const [owned] = await ctx.db
        .select({ id: customDomains.id })
        .from(customDomains)
        .where(
          and(
            eq(customDomains.id, input.domainId),
            eq(customDomains.workspaceId, ctx.workspace.id)
          )
        )
        .limit(1);

      if (!owned) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Custom domain not found." });
      }

      try {
        const updated = await syncCustomDomainStatus(owned.id, { db: ctx.db });
        if (!updated) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Custom domain not found." });
        }
        return updated;
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message:
            error instanceof Error ? error.message : "Could not check domain verification status.",
        });
      }
    }),

  attachTarget: protectedProcedure
    .input(
      z.object({
        domainId: z.string().uuid(),
        profileId: z.string().uuid().nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your Pro plan to update custom domains."
      );

      if (ctx.workspace.plan !== "PRO") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Custom domains require the Pro plan. Upgrade to manage domain targets.",
        });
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

      const [updated] = await ctx.db
        .update(customDomains)
        .set({
          profileId: input.profileId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(customDomains.id, input.domainId),
            eq(customDomains.workspaceId, ctx.workspace.id)
          )
        )
        .returning();

      if (!updated) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Custom domain not found." });
      }

      await invalidateCustomDomainCache(updated.hostname);
      await markDomainDirty({ domainId: updated.id });
      return updated;
    }),

  delete: protectedProcedure
    .input(z.object({ domainId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to remove custom domains."
      );

      const [existing] = await ctx.db
        .select()
        .from(customDomains)
        .where(
          and(
            eq(customDomains.id, input.domainId),
            eq(customDomains.workspaceId, ctx.workspace.id)
          )
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Custom domain not found." });
      }

      if (existing.cfHostnameId && isCloudflareSaasConfigured()) {
        const removed = await deleteCloudflareCustomHostname(existing.cfHostnameId).catch(
          () => false
        );
        if (!removed) {
          throw new TRPCError({
            code: "BAD_GATEWAY",
            message:
              "Could not remove the custom hostname from Cloudflare. Please retry in a moment.",
          });
        }
      }

      await ctx.db.delete(customDomains).where(eq(customDomains.id, existing.id));
      await invalidateCustomDomainCache(existing.hostname);
      await markDomainDirty({ domainId: existing.id });
      return { deletedId: existing.id };
    }),
});
