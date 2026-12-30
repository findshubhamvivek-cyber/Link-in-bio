import { and, eq, inArray, lt, lte } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { aiEditSessions, espDeliveryLogs, slugRedirects, uploads } from "@/db/schema";
import { logger } from "@/lib/logger";
import {
  createR2StorageAdapter,
  getPrivateFileBucket,
  isPrivateFileStorageConfigured,
  isStorageConfigured,
  type ObjectStorageAdapter,
} from "@/lib/storage/s3";

export interface MaintenanceCleanupResult {
  expiredRedirectsDeleted: number;
  abandonedUploadsDeleted: number;
  expiredEspLogsDeleted: number;
  expiredAiSessionsDeleted: number;
}

/**
 * Periodic DB & storage hygiene job:
 * 1. Deletes expired `slug_redirects` rows whose 90-day TTL has elapsed.
 * 2. Deletes abandoned `PENDING` upload rows (and any orphaned R2 objects) older than `UPLOAD_PENDING_TTL_HOURS`.
 * 3. Deletes `esp_delivery_logs` rows older than `ESP_DELIVERY_LOG_RETENTION_DAYS`.
 * 4. Deletes `ai_edit_sessions` rows older than `AI_EDIT_SESSION_RETENTION_DAYS`.
 */
export async function runMaintenanceCleanup(
  options: {
    db?: Database;
    now?: Date;
    publicStorage?: ObjectStorageAdapter | null;
    privateStorage?: ObjectStorageAdapter | null;
  } = {}
): Promise<MaintenanceCleanupResult> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const expiredRedirects = await db
    .delete(slugRedirects)
    .where(lte(slugRedirects.expiresAt, now))
    .returning({ oldSlug: slugRedirects.oldSlug });

  const cutoff = new Date(now.getTime() - env.UPLOAD_PENDING_TTL_HOURS * 3_600_000);
  const stalePendingUploads = await db
    .select({
      id: uploads.id,
      r2Key: uploads.r2Key,
      isPrivate: uploads.isPrivate,
    })
    .from(uploads)
    .where(and(eq(uploads.status, "PENDING"), lt(uploads.createdAt, cutoff)))
    .limit(500);

  if (stalePendingUploads.length > 0) {
    const publicStorage =
      options.publicStorage !== undefined
        ? options.publicStorage
        : isStorageConfigured()
          ? createR2StorageAdapter()
          : null;
    const privateStorage =
      options.privateStorage !== undefined
        ? options.privateStorage
        : isPrivateFileStorageConfigured()
          ? createR2StorageAdapter(undefined, getPrivateFileBucket())
          : null;

    for (const row of stalePendingUploads) {
      const adapter = row.isPrivate ? privateStorage : publicStorage;
      if (adapter && row.r2Key) {
        await adapter.deleteObject(row.r2Key).catch((err) => {
          logger.debug({ err, r2Key: row.r2Key }, "Ignoring missing R2 key on pending upload cleanup");
        });
      }
    }

    await db
      .delete(uploads)
      .where(inArray(uploads.id, stalePendingUploads.map((r) => r.id)));
  }

  const espLogCutoff = new Date(
    now.getTime() - env.ESP_DELIVERY_LOG_RETENTION_DAYS * 86_400_000
  );
  const expiredEspLogs = await db
    .delete(espDeliveryLogs)
    .where(lt(espDeliveryLogs.createdAt, espLogCutoff))
    .returning({ id: espDeliveryLogs.id });

  const aiSessionCutoff = new Date(
    now.getTime() - env.AI_EDIT_SESSION_RETENTION_DAYS * 86_400_000
  );
  const expiredAiSessions = await db
    .delete(aiEditSessions)
    .where(lt(aiEditSessions.createdAt, aiSessionCutoff))
    .returning({ id: aiEditSessions.id });

  const result: MaintenanceCleanupResult = {
    expiredRedirectsDeleted: expiredRedirects.length,
    abandonedUploadsDeleted: stalePendingUploads.length,
    expiredEspLogsDeleted: expiredEspLogs.length,
    expiredAiSessionsDeleted: expiredAiSessions.length,
  };

  if (
    result.expiredRedirectsDeleted > 0 ||
    result.abandonedUploadsDeleted > 0 ||
    result.expiredEspLogsDeleted > 0 ||
    result.expiredAiSessionsDeleted > 0
  ) {
    logger.info(
      result,
      "Completed maintenance cleanup of expired redirects, abandoned uploads, ESP logs, and AI edit sessions"
    );
  }

  return result;
}
