import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { uploads } from "@/db/schema";
import { getDownloadFileTypes } from "@/lib/renderer/presets";
import {
  createPresignedPrivateFilePutUpload,
  createPresignedPutUpload,
  isPrivateFileStorageConfigured,
  isStorageConfigured,
  verifyPrivateFileObjectHead,
} from "@/lib/storage/s3";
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
      fileConfigured: isPrivateFileStorageConfigured(),
      fileMaxBytes: env.UPLOAD_FILE_MAX_BYTES,
      allowedFileTypes: getDownloadFileTypes(),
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
        isPrivate: false,
        status: "PENDING",
      });

      return presigned;
    }),

  confirmUpload: protectedProcedure
    .input(z.object({ uploadId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to upload media."
      );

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

      if (upload.status === "READY") {
        return { uploadId: upload.id, jobId: null, status: upload.status };
      }

      const queue = getImageProcessingQueue();
      const job = await queue.add(
        "generate-variants",
        { uploadId: upload.id },
        { jobId: `img-${upload.id}` }
      );

      return { uploadId: upload.id, jobId: job.id ?? null, status: upload.status };
    }),

  requestFilePresignedUrl: protectedProcedure
    .input(
      z.object({
        filename: z.string().trim().min(1).max(180),
        mime: z.string().min(3).max(120),
        size: z.number().int().positive(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to upload downloadable files."
      );

      if (!isPrivateFileStorageConfigured()) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Private file storage (Cloudflare R2) is not configured yet.",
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
        presigned = await createPresignedPrivateFilePutUpload({
          workspaceId: ctx.workspace.id,
          filename: input.filename,
          mime: input.mime,
          size: input.size,
        });
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Invalid file upload parameters.",
        });
      }

      await ctx.db.insert(uploads).values({
        id: presigned.uploadId,
        workspaceId: ctx.workspace.id,
        uploadedByUserId: ctx.user.id,
        r2Key: presigned.r2Key,
        publicUrl: "",
        mime: input.mime,
        size: input.size,
        isPrivate: true,
        originalFilename: presigned.safeFilename,
        status: "PENDING",
      });

      return presigned;
    }),

  confirmFileUpload: protectedProcedure
    .input(z.object({ uploadId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertWorkspaceFullAccess(
        ctx.workspace,
        "Your workspace is in Lite mode. Reactivate your plan to upload downloadable files."
      );

      const [upload] = await ctx.db
        .select()
        .from(uploads)
        .where(
          and(
            eq(uploads.id, input.uploadId),
            eq(uploads.workspaceId, ctx.workspace.id),
            eq(uploads.isPrivate, true)
          )
        )
        .limit(1);

      if (!upload) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Private file upload not found." });
      }

      if (upload.status === "READY") {
        return {
          uploadId: upload.id,
          status: "READY" as const,
          filename: upload.originalFilename ?? "download",
          size: upload.size,
          mime: upload.mime,
        };
      }

      if (!isPrivateFileStorageConfigured()) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Private file storage (Cloudflare R2) is not configured yet.",
        });
      }

      let verifiedSize = upload.size;
      try {
        const verified = await verifyPrivateFileObjectHead({
          r2Key: upload.r2Key,
          expectedMime: upload.mime,
        });
        verifiedSize = verified.size;
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error
              ? `Could not verify uploaded file in storage: ${error.message}`
              : "Uploaded file was not found in private storage.",
        });
      }

      await ctx.db
        .update(uploads)
        .set({ status: "READY", size: verifiedSize })
        .where(eq(uploads.id, upload.id));

      return {
        uploadId: upload.id,
        status: "READY" as const,
        filename: upload.originalFilename ?? "download",
        size: verifiedSize,
        mime: upload.mime,
      };
    }),
});
