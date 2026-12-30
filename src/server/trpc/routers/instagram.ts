import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { instagramConnections, profiles } from "@/db/schema";
import {
  createInstagramOAuthAuthorizeUrl,
  isInstagramOAuthConfigured,
  syncInstagramProfile,
} from "@/lib/integrations/instagram";
import { pruneInstagramMirroredUploads } from "@/lib/storage/cleanup";
import { isTokenEncryptionConfigured } from "@/lib/trust/encryption";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";
import { createTRPCRouter, protectedProcedure } from "../init";
import { assertWorkspaceFullAccess } from "./workspace";

export const instagramRouter = createTRPCRouter({
  status: protectedProcedure
    .input(z.object({ profileId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [ownedProfile] = await ctx.db
        .select({ id: profiles.id })
        .from(profiles)
        .where(
          and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!ownedProfile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      const [featureEnabled, connRows] = await Promise.all([
        isFeatureEnabled("instagram_sync_enabled", ctx.db),
        ctx.db
          .select({
            id: instagramConnections.id,
            igUserId: instagramConnections.igUserId,
            igUsername: instagramConnections.igUsername,
            tokenExpiresAt: instagramConnections.tokenExpiresAt,
            autoSyncEnabled: instagramConnections.autoSyncEnabled,
            syncBlockId: instagramConnections.syncBlockId,
            lastSyncedAt: instagramConnections.lastSyncedAt,
            lastError: instagramConnections.lastError,
            createdAt: instagramConnections.createdAt,
          })
          .from(instagramConnections)
          .where(eq(instagramConnections.profileId, ownedProfile.id))
          .limit(1),
      ]);

      return {
        featureEnabled,
        oauthConfigured: isInstagramOAuthConfigured(),
        encryptionConfigured: isTokenEncryptionConfigured(),
        syncIntervalSeconds: getEnv().INSTAGRAM_SYNC_INTERVAL_SECONDS,
        connection: connRows[0] ?? null,
      };
    }),

  beginConnect: protectedProcedure
    .input(z.object({ profileId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to connect Instagram auto-sync."
      );

      const featureEnabled = await isFeatureEnabled("instagram_sync_enabled", ctx.db);
      if (!featureEnabled) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Instagram Business auto-sync is not enabled on this instance yet.",
        });
      }

      const [ownedProfile] = await ctx.db
        .select({ id: profiles.id })
        .from(profiles)
        .where(
          and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!ownedProfile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      try {
        const { authorizeUrl } = await createInstagramOAuthAuthorizeUrl({
          userId: ctx.user.id,
          workspaceId: ctx.workspace.id,
          profileId: ownedProfile.id,
        });
        return { authorizeUrl };
      } catch (error) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            error instanceof Error ? error.message : "Instagram OAuth is not configured.",
        });
      }
    }),

  syncNow: protectedProcedure
    .input(z.object({ profileId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to sync Instagram posts."
      );

      const [ownedProfile] = await ctx.db
        .select({ id: profiles.id })
        .from(profiles)
        .where(
          and(eq(profiles.id, input.profileId), eq(profiles.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!ownedProfile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Profile not found." });
      }

      try {
        return await syncInstagramProfile(ownedProfile.id, { db: ctx.db });
      } catch (error) {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: error instanceof Error ? error.message : "Could not sync Instagram media.",
        });
      }
    }),

  updateSettings: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        autoSyncEnabled: z.boolean(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to change sync settings."
      );

      const [updated] = await ctx.db
        .update(instagramConnections)
        .set({
          autoSyncEnabled: input.autoSyncEnabled,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(instagramConnections.profileId, input.profileId),
            eq(instagramConnections.workspaceId, ctx.workspace.id)
          )
        )
        .returning({
          id: instagramConnections.id,
          autoSyncEnabled: instagramConnections.autoSyncEnabled,
        });

      if (!updated) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Instagram connection not found." });
      }

      return updated;
    }),

  disconnect: protectedProcedure
    .input(z.object({ profileId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to manage integrations."
      );

      const [deleted] = await ctx.db
        .delete(instagramConnections)
        .where(
          and(
            eq(instagramConnections.profileId, input.profileId),
            eq(instagramConnections.workspaceId, ctx.workspace.id)
          )
        )
        .returning({ id: instagramConnections.id });

      if (!deleted) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Instagram connection not found." });
      }

      await pruneInstagramMirroredUploads({
        db: ctx.db,
        workspaceId: ctx.workspace.id,
        profileId: input.profileId,
        keepR2Keys: [],
      }).catch(() => undefined);

      return { disconnected: true };
    }),
});
