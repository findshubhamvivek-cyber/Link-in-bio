import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { espProviderIdSchema, getEspProviderCatalog } from "@/lib/esp/providers";
import {
  createEspConnection,
  deleteEspConnection,
  EspServiceError,
  listConnectionDeliveryLogs,
  listWorkspaceEspConnections,
  rotateWebhookSigningSecret,
  testEspConnection,
  updateEspConnection,
} from "@/lib/esp/service";
import { isTokenEncryptionConfigured } from "@/lib/trust/encryption";
import { assertWorkspaceRole, createTRPCRouter, protectedProcedure } from "../init";
import { isWorkspaceFullAccess } from "./workspace";

function rethrowEspError(error: unknown): never {
  if (error instanceof EspServiceError) {
    throw new TRPCError({
      code: error.code,
      message: error.message,
    });
  }
  throw error;
}

export const espRouter = createTRPCRouter({
  list: protectedProcedure.query(async ({ ctx }) => {
    const env = getEnv();
    const connections = await listWorkspaceEspConnections(ctx.workspace.id, { db: ctx.db });
    const isLiteMode = !isWorkspaceFullAccess(ctx.workspace);

    return {
      connections,
      providersCatalog: getEspProviderCatalog(),
      maxConnections: env.ESP_MAX_CONNECTIONS_PER_WORKSPACE,
      encryptionConfigured: isTokenEncryptionConfigured(),
      isLiteMode,
      canManage: ctx.workspaceRole === "OWNER" || ctx.workspaceRole === "ADMIN",
      autoDisableThreshold: env.ESP_AUTO_DISABLE_FAILURE_THRESHOLD,
      logRetentionDays: env.ESP_DELIVERY_LOG_RETENTION_DAYS,
      maxAttempts: env.ESP_DELIVERY_MAX_ATTEMPTS,
    };
  }),

  create: protectedProcedure
    .input(
      z.object({
        provider: espProviderIdSchema,
        label: z.string().trim().min(1).max(80),
        profileId: z.string().uuid().nullable().optional(),
        secret: z.string().max(512).optional(),
        config: z.record(z.string(), z.unknown()),
        syncFormSubmissions: z.boolean().optional(),
        syncLeadGates: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceRole(
        ctx.workspaceRole,
        ["OWNER", "ADMIN"],
        "Only workspace owners and admins can configure ESP integrations."
      );

      try {
        return await createEspConnection(
          {
            workspaceId: ctx.workspace.id,
            profileId: input.profileId ?? null,
            provider: input.provider,
            label: input.label,
            secret: input.secret,
            config: input.config,
            syncFormSubmissions: input.syncFormSubmissions,
            syncLeadGates: input.syncLeadGates,
          },
          { db: ctx.db }
        );
      } catch (error) {
        rethrowEspError(error);
      }
    }),

  update: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().uuid(),
        label: z.string().trim().min(1).max(80).optional(),
        profileId: z.string().uuid().nullable().optional(),
        isEnabled: z.boolean().optional(),
        secret: z.string().max(512).optional(),
        config: z.record(z.string(), z.unknown()).optional(),
        syncFormSubmissions: z.boolean().optional(),
        syncLeadGates: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceRole(
        ctx.workspaceRole,
        ["OWNER", "ADMIN"],
        "Only workspace owners and admins can update ESP integrations."
      );

      try {
        return await updateEspConnection(
          {
            workspaceId: ctx.workspace.id,
            connectionId: input.connectionId,
            label: input.label,
            profileId: input.profileId,
            isEnabled: input.isEnabled,
            secret: input.secret,
            config: input.config,
            syncFormSubmissions: input.syncFormSubmissions,
            syncLeadGates: input.syncLeadGates,
          },
          { db: ctx.db }
        );
      } catch (error) {
        rethrowEspError(error);
      }
    }),

  rotateSecret: protectedProcedure
    .input(z.object({ connectionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceRole(
        ctx.workspaceRole,
        ["OWNER", "ADMIN"],
        "Only workspace owners and admins can rotate webhook signing secrets."
      );

      try {
        return await rotateWebhookSigningSecret(
          {
            workspaceId: ctx.workspace.id,
            connectionId: input.connectionId,
          },
          { db: ctx.db }
        );
      } catch (error) {
        rethrowEspError(error);
      }
    }),

  delete: protectedProcedure
    .input(z.object({ connectionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceRole(
        ctx.workspaceRole,
        ["OWNER", "ADMIN"],
        "Only workspace owners and admins can delete ESP integrations."
      );

      try {
        return await deleteEspConnection(
          {
            workspaceId: ctx.workspace.id,
            connectionId: input.connectionId,
          },
          { db: ctx.db }
        );
      } catch (error) {
        rethrowEspError(error);
      }
    }),

  test: protectedProcedure
    .input(z.object({ connectionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceRole(
        ctx.workspaceRole,
        ["OWNER", "ADMIN"],
        "Only workspace owners and admins can test ESP integrations."
      );

      try {
        return await testEspConnection(
          {
            workspaceId: ctx.workspace.id,
            connectionId: input.connectionId,
          },
          { db: ctx.db }
        );
      } catch (error) {
        rethrowEspError(error);
      }
    }),

  logs: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().uuid(),
        limit: z.number().int().min(1).max(100).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      try {
        return await listConnectionDeliveryLogs(
          {
            workspaceId: ctx.workspace.id,
            connectionId: input.connectionId,
            limit: input.limit,
          },
          { db: ctx.db }
        );
      } catch (error) {
        rethrowEspError(error);
      }
    }),
});
