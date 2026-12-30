import { and, eq, inArray, like, notInArray } from "drizzle-orm";
import type { Database } from "@/db";
import { blocks, profiles, qrCodes, uploads } from "@/db/schema";
import { logger } from "@/lib/logger";
import { migrateQrDesign } from "@/lib/schemas/growth-tools";
import {
  createR2StorageAdapter,
  getPrivateFileBucket,
  isPrivateFileStorageConfigured,
  isStorageConfigured,
  type ObjectStorageAdapter,
} from "./s3";

function collectUploadStorageKeys(row: {
  r2Key: string;
  isPrivate: boolean;
  variants: Record<string, { r2Key?: string }> | null;
}): { publicKeys: string[]; privateKeys: string[] } {
  if (row.isPrivate) {
    return {
      publicKeys: [],
      privateKeys: row.r2Key ? [row.r2Key] : [],
    };
  }
  const publicKeys: string[] = [];
  if (row.r2Key) publicKeys.push(row.r2Key);
  if (row.variants && typeof row.variants === "object") {
    for (const variant of Object.values(row.variants)) {
      if (variant?.r2Key) publicKeys.push(variant.r2Key);
    }
  }
  return { publicKeys, privateKeys: [] };
}

async function deleteStorageKeysBestEffort(input: {
  publicKeys: string[];
  privateKeys: string[];
  publicStorage?: ObjectStorageAdapter | null;
  privateStorage?: ObjectStorageAdapter | null;
}): Promise<number> {
  const publicStorage =
    input.publicStorage !== undefined
      ? input.publicStorage
      : isStorageConfigured()
        ? createR2StorageAdapter()
        : null;
  const privateStorage =
    input.privateStorage !== undefined
      ? input.privateStorage
      : isPrivateFileStorageConfigured()
        ? createR2StorageAdapter(undefined, getPrivateFileBucket())
        : null;

  let deleted = 0;

  if (publicStorage && input.publicKeys.length > 0) {
    for (const key of Array.from(new Set(input.publicKeys))) {
      await publicStorage
        .deleteObject(key)
        .then(() => {
          deleted += 1;
        })
        .catch((err) => {
          logger.warn({ err, key }, "Failed to delete orphaned public R2 object");
        });
    }
  }

  if (privateStorage && input.privateKeys.length > 0) {
    for (const key of Array.from(new Set(input.privateKeys))) {
      await privateStorage
        .deleteObject(key)
        .then(() => {
          deleted += 1;
        })
        .catch((err) => {
          logger.warn({ err, key }, "Failed to delete orphaned private R2 object");
        });
    }
  }

  return deleted;
}

/**
 * Safely deletes candidate `uploads` rows (and their public/private R2 objects) ONLY if
 * no remaining `profiles`, `blocks` (including soft-deleted trash), or `qr_codes` designs
 * in the workspace still reference them.
 */
export async function cleanupUnreferencedUploads(input: {
  db: Database;
  candidateUploadIds: string[];
  publicStorage?: ObjectStorageAdapter | null;
  privateStorage?: ObjectStorageAdapter | null;
}): Promise<{ deletedUploadRows: number; deletedStorageObjects: number }> {
  const uniqueIds = Array.from(new Set(input.candidateUploadIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { deletedUploadRows: 0, deletedStorageObjects: 0 };
  }

  const candidateRows = await input.db
    .select({
      id: uploads.id,
      workspaceId: uploads.workspaceId,
      r2Key: uploads.r2Key,
      isPrivate: uploads.isPrivate,
      variants: uploads.variants,
    })
    .from(uploads)
    .where(inArray(uploads.id, uniqueIds));

  if (candidateRows.length === 0) {
    return { deletedUploadRows: 0, deletedStorageObjects: 0 };
  }

  const workspaceIds = Array.from(new Set(candidateRows.map((r) => r.workspaceId)));

  const [refAvatars, refThumbs, refFiles, wsQrs] = await Promise.all([
    input.db
      .select({ id: profiles.avatarUploadId })
      .from(profiles)
      .where(inArray(profiles.avatarUploadId, uniqueIds)),
    input.db
      .select({ id: blocks.thumbnailUploadId })
      .from(blocks)
      .where(inArray(blocks.thumbnailUploadId, uniqueIds)),
    input.db
      .select({ id: blocks.fileUploadId })
      .from(blocks)
      .where(inArray(blocks.fileUploadId, uniqueIds)),
    input.db
      .select({ design: qrCodes.design })
      .from(qrCodes)
      .where(inArray(qrCodes.workspaceId, workspaceIds)),
  ]);

  const referenced = new Set<string>();
  for (const r of refAvatars) if (r.id) referenced.add(r.id);
  for (const r of refThumbs) if (r.id) referenced.add(r.id);
  for (const r of refFiles) if (r.id) referenced.add(r.id);
  for (const q of wsQrs) {
    const logoId = migrateQrDesign(q.design).logoUploadId;
    if (logoId) referenced.add(logoId);
  }

  const orphaned = candidateRows.filter((row) => !referenced.has(row.id));
  if (orphaned.length === 0) {
    return { deletedUploadRows: 0, deletedStorageObjects: 0 };
  }

  await input.db
    .delete(uploads)
    .where(
      inArray(
        uploads.id,
        orphaned.map((r) => r.id)
      )
    );

  const publicKeys: string[] = [];
  const privateKeys: string[] = [];
  for (const row of orphaned) {
    const keys = collectUploadStorageKeys(
      row as {
        r2Key: string;
        isPrivate: boolean;
        variants: Record<string, { r2Key?: string }> | null;
      }
    );
    publicKeys.push(...keys.publicKeys);
    privateKeys.push(...keys.privateKeys);
  }

  const deletedStorageObjects = await deleteStorageKeysBestEffort({
    publicKeys,
    privateKeys,
    publicStorage: input.publicStorage,
    privateStorage: input.privateStorage,
  });

  return {
    deletedUploadRows: orphaned.length,
    deletedStorageObjects,
  };
}

/**
 * Prunes `ig-mirror/<workspaceId>/<profileId>/*.webp` objects and `uploads` rows
 * that are no longer in `keepR2Keys` (pass `[]` to delete all mirrored thumbnails for a profile).
 */
export async function pruneInstagramMirroredUploads(input: {
  db: Database;
  workspaceId: string;
  profileId: string;
  keepR2Keys?: string[];
  storage?: ObjectStorageAdapter | null;
}): Promise<number> {
  const prefix = `ig-mirror/${input.workspaceId}/${input.profileId}/%`;
  const keep = Array.from(new Set((input.keepR2Keys ?? []).filter(Boolean)));

  const cond =
    keep.length > 0
      ? and(
          eq(uploads.workspaceId, input.workspaceId),
          like(uploads.r2Key, prefix),
          notInArray(uploads.r2Key, keep)
        )
      : and(eq(uploads.workspaceId, input.workspaceId), like(uploads.r2Key, prefix));

  const staleRows = await input.db
    .delete(uploads)
    .where(cond)
    .returning({ r2Key: uploads.r2Key });

  if (staleRows.length === 0) {
    return 0;
  }

  await deleteStorageKeysBestEffort({
    publicKeys: staleRows.map((r) => r.r2Key).filter(Boolean),
    privateKeys: [],
    publicStorage: input.storage,
    privateStorage: null,
  });

  return staleRows.length;
}
