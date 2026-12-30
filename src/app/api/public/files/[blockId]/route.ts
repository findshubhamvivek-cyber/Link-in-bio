import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { blocks, profiles, uploads, users, workspaces } from "@/db/schema";
import { isBlockContainerPubliclyVisible } from "@/lib/blocks/public-access";
import {
  createPresignedPrivateFileGetUrl,
  isPrivateFileStorageConfigured,
} from "@/lib/storage/s3";
import { extractClientIp, hashIpDaily } from "@/lib/trust/crypto";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FileDownloadSigner = (input: {
  r2Key: string;
  filename: string;
  mime?: string;
}) => Promise<{ downloadUrl: string; expiresInSeconds: number }>;

export async function handlePublicFileDownload(
  request: Request,
  blockId: string,
  options: {
    db?: Database;
    now?: Date;
    skipRateLimit?: boolean;
    signer?: FileDownloadSigner;
  } = {}
): Promise<Response> {
  const noStoreHeaders = { "Cache-Control": "private, no-store" };

  if (!UUID_REGEX.test(blockId)) {
    return NextResponse.json(
      { error: "File not found." },
      { status: 404, headers: noStoreHeaders }
    );
  }

  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  if (!options.skipRateLimit) {
    const ipHash = hashIpDaily(extractClientIp(request.headers), env.BETTER_AUTH_SECRET, now);
    const rate = await checkRateLimit({
      namespace: "file_download",
      identifier: `${blockId}:${ipHash}`,
      limit: env.RATE_LIMIT_FILE_DOWNLOAD_MAX,
      windowSeconds: env.RATE_LIMIT_FILE_DOWNLOAD_WINDOW_SECONDS,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Download rate limit exceeded. Please wait a moment." },
        { status: 429, headers: noStoreHeaders }
      );
    }
  }

  const [record] = await db
    .select({
      block: blocks,
      profile: profiles,
      workspace: workspaces,
      upload: uploads,
      ownerDeletedAt: users.deletedAt,
    })
    .from(blocks)
    .innerJoin(profiles, eq(profiles.id, blocks.profileId))
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .innerJoin(uploads, eq(uploads.id, blocks.fileUploadId))
    .where(
      and(
        eq(blocks.id, blockId),
        eq(blocks.type, "FILE_DOWNLOAD"),
        eq(blocks.isHidden, false),
        isNull(blocks.deletedAt),
        eq(uploads.isPrivate, true),
        eq(uploads.status, "READY")
      )
    )
    .limit(1);

  if (
    !record ||
    record.ownerDeletedAt ||
    record.profile.isSuspended ||
    record.workspace.subscriptionStatus === "PROSPECT" ||
    !isWorkspaceFullAccess(record.workspace, now) ||
    !(await isBlockContainerPubliclyVisible(db, record.block, now))
  ) {
    return NextResponse.json(
      { error: "Download is currently unavailable." },
      { status: 404, headers: noStoreHeaders }
    );
  }

  // Prevent bypassing content gates by hitting the file route directly
  if (record.block.gateConfig) {
    return NextResponse.json(
      { error: "This file is protected by an access gate." },
      { status: 403, headers: noStoreHeaders }
    );
  }

  const signer = options.signer;
  if (!signer && !isPrivateFileStorageConfigured()) {
    return NextResponse.json(
      { error: "File storage is not configured." },
      { status: 503, headers: noStoreHeaders }
    );
  }

  const signed = signer
    ? await signer({
        r2Key: record.upload.r2Key,
        filename: record.upload.originalFilename ?? "download",
        mime: record.upload.mime,
      })
    : await createPresignedPrivateFileGetUrl({
        r2Key: record.upload.r2Key,
        filename: record.upload.originalFilename ?? "download",
        mime: record.upload.mime,
      });

  return new Response(null, {
    status: 302,
    headers: {
      Location: signed.downloadUrl,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ blockId: string }> }
) {
  const { blockId } = await context.params;
  return handlePublicFileDownload(request, blockId);
}
