import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { uploads } from "@/db/schema";
import { createPresignedPutUpload, isStorageConfigured } from "@/lib/storage/s3";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { getImageProcessingQueue } from "@/worker/queues";
import { createTRPCRouter, protectedProcedure } from "../init";
import { assertWorkspaceFullAccess } from "./workspace";

export const uploadRouter = createTRPCRouter({
  config: protectedProcedure.query(() => {
    const env = getEnv();
    return {
      configured: isStorageConfigured(),
      maxBytes: env.UPLOAD_MAX_BYTES,
      allowedMimeTypes: env.UPLOAD_ALLOWED_MIME_TYPES,
    };
  }),

  requestPresignedUrl: protectedProcedure
    .input(
      z.object({
        mime: z.string().min(3).max(80),
        size: z.number().int().positive(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to upload media."
      );

      if (!isStorageConfigured()) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Object storage (Cloudflare R2) is not configured yet.",
        });
      }

      if (!ctx.skipRateLimit) {
        const env = getEnv();
        const rate = await checkRateLimit({
          namespace: "upload",
          identifier: ctx.workspace.id,
          limit: env.RATE_LIMIT_UPLOAD_MAX,
          windowSeconds: env.RATE_LIMIT_UPLOAD_WINDOW_SECONDS,
        });
        if (!rate.allowed) {
          throw new TRPCError({
            code: "TOO_MANY_REQUESTS",
            message: "Upload limit reached. Please wait before uploading more files.",
          });
        }
      }

      let presigned;
      try {
        presigned = await createPresignedPutUpload({
          workspaceId: ctx.workspace.id,
          mime: input.mime,
          size: input.size,
        });
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Invalid upload parameters.",
        });
      }

      await ctx.db.insert(uploads).values({
        id: presigned.uploadId,
        workspaceId: ctx.workspace.id,
        uploadedByUserId: ctx.user.id,
        r2Key: presigned.r2Key,
        publicUrl: presigned.publicUrl,
        mime: input.mime,
        size: input.size,
        status: "PENDING",
      });

      return presigned;
    }),

  confirmUpload: protectedProcedure
    .input(z.object({ uploadId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [upload] = await ctx.db
        .select()
        .from(uploads)
        .where(
          and(eq(uploads.id, input.uploadId), eq(uploads.workspaceId, ctx.workspace.id))
        )
        .limit(1);

      if (!upload) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Upload record not found." });
      }

      const queue = getImageProcessingQueue();
      const job = await queue.add(
        "generate-variants",
        { uploadId: upload.id },
        { jobId: `img:${upload.id}` }
      );

      return { uploadId: upload.id, jobId: job.id ?? null, status: upload.status };
    }),
});
