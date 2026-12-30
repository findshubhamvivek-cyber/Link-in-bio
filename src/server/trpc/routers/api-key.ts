import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { getEnv } from "@/config/env";
import {
  ApiKeyServiceError,
  createWorkspaceApiKey,
  listWorkspaceApiKeys,
  revokeWorkspaceApiKey,
  rotateWorkspaceApiKey,
} from "@/lib/api/keys";
import { apiScopeSchema, getApiScopeCatalog } from "@/lib/api/scopes";
import { assertWorkspaceRole, createTRPCRouter, protectedProcedure } from "../init";
import { isWorkspaceFullAccess } from "./workspace";

function rethrowApiKeyError(error: unknown): never {
  if (error instanceof ApiKeyServiceError) {
    throw new TRPCError({
      code: error.code,
      message: error.message,
    });
  }
  throw error;
}

export const apiKeyRouter = createTRPCRouter({
  list: protectedProcedure.query(async ({ ctx }) => {
    const env = getEnv();
    const keys = await listWorkspaceApiKeys(ctx.workspace.id, { db: ctx.db });
    const isLiteMode = !isWorkspaceFullAccess(ctx.workspace);

    return {
      apiKeys: keys,
      isProPlan: ctx.workspace.plan === "PRO",
      isLiteMode,
      canManageKeys: ctx.workspaceRole === "OWNER" || ctx.workspaceRole === "ADMIN",
      maxApiKeys: env.MAX_API_KEYS_PER_WORKSPACE,
      minExpiryDays: env.API_KEY_MIN_EXPIRY_DAYS,
      maxExpiryDays: env.API_KEY_MAX_EXPIRY_DAYS,
      apiKeyPrefix: env.API_KEY_PREFIX,
      rateLimitPerWindow: env.RATE_LIMIT_API_KEY_MAX,
      rateLimitWindowSeconds: env.RATE_LIMIT_API_KEY_WINDOW_SECONDS,
      apiBaseUrl: env.APP_URL.replace(/\/$/, ""),
      scopesCatalog: getApiScopeCatalog(),
    };
  }),

  create: protectedProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(80),
        scopes: z.array(apiScopeSchema).min(1).max(20),
        expiresInDays: z.number().int().positive().nullable().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceRole(
        ctx.workspaceRole,
        ["OWNER", "ADMIN"],
        "Only workspace owners and admins can create API keys."
      );

      try {
        return await createWorkspaceApiKey({
          workspaceId: ctx.workspace.id,
          userId: ctx.user.id,
          name: input.name,
          scopes: input.scopes,
          expiresInDays: input.expiresInDays ?? null,
          db: ctx.db,
        });
      } catch (error) {
        rethrowApiKeyError(error);
      }
    }),

  rotate: protectedProcedure
    .input(z.object({ keyId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceRole(
        ctx.workspaceRole,
        ["OWNER", "ADMIN"],
        "Only workspace owners and admins can rotate API keys."
      );

      try {
        return await rotateWorkspaceApiKey({
          workspaceId: ctx.workspace.id,
          userId: ctx.user.id,
          keyId: input.keyId,
          db: ctx.db,
        });
      } catch (error) {
        rethrowApiKeyError(error);
      }
    }),

  revoke: protectedProcedure
    .input(z.object({ keyId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceRole(
        ctx.workspaceRole,
        ["OWNER", "ADMIN"],
        "Only workspace owners and admins can revoke API keys."
      );

      try {
        return await revokeWorkspaceApiKey({
          workspaceId: ctx.workspace.id,
          keyId: input.keyId,
          db: ctx.db,
        });
      } catch (error) {
        rethrowApiKeyError(error);
      }
    }),
});
