import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { profiles } from "@/db/schema";
import {
  AiServiceError,
  getWorkspaceAiQuotaSnapshot,
  isAiConfigured,
} from "@/lib/ai/client";
import { getAiWordmarkStyles } from "@/lib/ai/schemas";
import {
  applyAiEditSession,
  discardAiEditSession,
  generateAiWordmark,
  listAiEditSessions,
  previewAiPageEdit,
  saveProfileWordmark,
  undoAiEditSession,
  updateProfileAiChatSettings,
} from "@/lib/ai/studio";
import { migrateProfileSettings, profileAiChatConfigSchema } from "@/lib/schemas/bio";
import { createTRPCRouter, protectedProcedure } from "../init";
import { isWorkspaceFullAccess } from "./workspace";

function rethrowAiError(error: unknown): never {
  if (error instanceof AiServiceError) {
    const trpcCode =
      error.code === "SERVICE_UNAVAILABLE" ? "PRECONDITION_FAILED" : error.code;
    throw new TRPCError({
      code: trpcCode,
      message: error.message,
    });
  }
  throw error;
}

export const aiRouter = createTRPCRouter({
  status: protectedProcedure
    .input(z.object({ profileId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const env = getEnv();
      const [profileRow] = await ctx.db
        .select({
          id: profiles.id,
          displayName: profiles.displayName,
          settings: profiles.settings,
        })
        .from(profiles)
        .where(
          and(
            eq(profiles.id, input.profileId),
            eq(profiles.workspaceId, ctx.workspace.id)
          )
        )
        .limit(1);

      if (!profileRow) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Profile not found in this workspace.",
        });
      }

      const [quota, sessions] = await Promise.all([
        getWorkspaceAiQuotaSnapshot(ctx.workspace.id, ctx.workspace.plan, { db: ctx.db }),
        listAiEditSessions(ctx.workspace.id, profileRow.id, { db: ctx.db }),
      ]);

      const settings = migrateProfileSettings(profileRow.settings);

      return {
        configured: isAiConfigured(),
        model: env.AI_MODEL ?? null,
        plan: ctx.workspace.plan,
        isLiteMode: !isWorkspaceFullAccess(ctx.workspace),
        quota,
        wordmarkStyles: getAiWordmarkStyles(),
        maxPromptChars: env.AI_MAX_PROMPT_CHARS,
        maxSvgBytes: env.AI_WORDMARK_MAX_SVG_BYTES,
        sessionRetentionDays: env.AI_EDIT_SESSION_RETENTION_DAYS,
        chatRateLimitMax: env.RATE_LIMIT_AI_CHAT_MAX,
        chatRateLimitWindowSeconds: env.RATE_LIMIT_AI_CHAT_WINDOW_SECONDS,
        turnstileEnabled: Boolean(env.TURNSTILE_SECRET_KEY),
        sessions,
        profileAiState: {
          wordmarkEnabled: Boolean(settings.wordmarkEnabled && settings.wordmarkSvg),
          wordmarkSvg: settings.wordmarkSvg ?? null,
          aiChat: settings.aiChat ?? { enabled: false },
        },
      };
    }),

  previewEdit: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        prompt: z.string().trim().min(3).max(4000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await previewAiPageEdit(
          {
            workspaceId: ctx.workspace.id,
            profileId: input.profileId,
            userId: ctx.user.id,
            prompt: input.prompt,
          },
          { db: ctx.db, skipRateLimit: ctx.skipRateLimit }
        );
      } catch (error) {
        rethrowAiError(error);
      }
    }),

  applyEdit: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await applyAiEditSession(
          {
            workspaceId: ctx.workspace.id,
            sessionId: input.sessionId,
          },
          { db: ctx.db }
        );
      } catch (error) {
        rethrowAiError(error);
      }
    }),

  undoEdit: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await undoAiEditSession(
          {
            workspaceId: ctx.workspace.id,
            sessionId: input.sessionId,
          },
          { db: ctx.db }
        );
      } catch (error) {
        rethrowAiError(error);
      }
    }),

  discardEdit: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await discardAiEditSession(
          {
            workspaceId: ctx.workspace.id,
            sessionId: input.sessionId,
          },
          { db: ctx.db }
        );
      } catch (error) {
        rethrowAiError(error);
      }
    }),

  generateWordmark: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        text: z.string().trim().min(1).max(40),
        styleId: z.string().min(1).max(64),
        accentColor: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .optional(),
        inkColor: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await generateAiWordmark(
          {
            workspaceId: ctx.workspace.id,
            profileId: input.profileId,
            text: input.text,
            styleId: input.styleId,
            accentColor: input.accentColor,
            inkColor: input.inkColor,
          },
          { db: ctx.db, skipRateLimit: ctx.skipRateLimit }
        );
      } catch (error) {
        rethrowAiError(error);
      }
    }),

  saveWordmark: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        wordmarkEnabled: z.boolean(),
        wordmarkSvg: z.string().max(65536).nullable().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await saveProfileWordmark(
          {
            workspaceId: ctx.workspace.id,
            profileId: input.profileId,
            wordmarkEnabled: input.wordmarkEnabled,
            wordmarkSvg: input.wordmarkSvg,
          },
          { db: ctx.db }
        );
      } catch (error) {
        rethrowAiError(error);
      }
    }),

  updateChatSettings: protectedProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        config: profileAiChatConfigSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await updateProfileAiChatSettings(
          {
            workspaceId: ctx.workspace.id,
            profileId: input.profileId,
            config: input.config,
          },
          { db: ctx.db }
        );
      } catch (error) {
        rethrowAiError(error);
      }
    }),
});
