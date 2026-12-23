import { and, asc, eq, inArray, isNotNull, lte, ne } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import {
  analyticsHourlyRollups,
  blocks,
  profiles,
  promoGrants,
  sessions,
  uploads,
  users,
  workspaces,
} from "@/db/schema";
import { markWorkspaceProfilesDirty } from "@/lib/billing/plans";
import { logger } from "@/lib/logger";
import {
  createR2StorageAdapter,
  isStorageConfigured,
  type ObjectStorageAdapter,
} from "@/lib/storage/s3";

const DAY_MS = 24 * 60 * 60 * 1000;

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? "" : String(value);
  if (raw.includes(",") || raw.includes('"') || raw.includes("\n") || raw.includes("\r")) {
    return `"${raw.replaceAll('"', '""')}"`;
  }
  return raw;
}

export interface ExportedAccountBundle {
  exportedAt: string;
  user: {
    id: string;
    name: string;
    email: string;
    timezone: string;
    emailVerified: boolean;
    createdAt: string;
  };
  workspace: {
    id: string;
    name: string;
    plan: string;
    subscriptionStatus: string;
    billingInterval: string | null;
    billingCurrency: string | null;
    accessExpiresAt: string;
    createdAt: string;
  } | null;
  profiles: Array<{
    id: string;
    slug: string;
    displayName: string;
    bio: string;
    theme: unknown;
    seo: unknown;
    settings: unknown;
    trackingPixels: unknown;
    liteLinkIds: string[];
    blocks: Array<{
      id: string;
      type: string;
      layout: string;
      title: string;
      url: string | null;
      isHidden: boolean;
      orderKey: string;
      data: unknown;
    }>;
  }>;
  uploads: Array<{
    id: string;
    publicUrl: string;
    mime: string;
    size: number;
    status: string;
    createdAt: string;
  }>;
  promoGrants: Array<{
    source: string;
    plan: string;
    durationDays: number;
    grantedUntil: string;
    createdAt: string;
  }>;
  analyticsHourlyRollups: Array<{
    profileId: string;
    bucketHour: string;
    eventType: string;
    blockKey: string;
    pageMode: string;
    referrerHost: string;
    count: number;
  }>;
}

export async function exportUserAccountData(
  db: Database,
  userId: string
): Promise<{ bundle: ExportedAccountBundle; csv: string }> {
  const [userRow] = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      timezone: users.timezone,
      emailVerified: users.emailVerified,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!userRow) {
    throw new Error("Account not found.");
  }

  const [workspaceRow] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.ownerId, userId))
    .limit(1);

  const profileRows = workspaceRow
    ? await db
        .select()
        .from(profiles)
        .where(eq(profiles.workspaceId, workspaceRow.id))
        .orderBy(asc(profiles.createdAt))
    : [];

  const profileIds = profileRows.map((p) => p.id);

  const blockRows =
    profileIds.length > 0
      ? await db
          .select()
          .from(blocks)
          .where(inArray(blocks.profileId, profileIds))
          .orderBy(asc(blocks.orderKey), asc(blocks.createdAt))
      : [];

  const uploadRows = workspaceRow
    ? await db
        .select()
        .from(uploads)
        .where(eq(uploads.workspaceId, workspaceRow.id))
        .orderBy(asc(uploads.createdAt))
    : [];

  const grantRows = workspaceRow
    ? await db
        .select()
        .from(promoGrants)
        .where(eq(promoGrants.workspaceId, workspaceRow.id))
        .orderBy(asc(promoGrants.createdAt))
    : [];

  const rollupRows =
    profileIds.length > 0
      ? await db
          .select()
          .from(analyticsHourlyRollups)
          .where(inArray(analyticsHourlyRollups.profileId, profileIds))
          .orderBy(asc(analyticsHourlyRollups.bucketHour))
      : [];

  const blocksByProfile = new Map<string, typeof blockRows>();
  for (const b of blockRows) {
    const list = blocksByProfile.get(b.profileId) ?? [];
    list.push(b);
    blocksByProfile.set(b.profileId, list);
  }

  const bundle: ExportedAccountBundle = {
    exportedAt: new Date().toISOString(),
    user: {
      id: userRow.id,
      name: userRow.name,
      email: userRow.email,
      timezone: userRow.timezone,
      emailVerified: userRow.emailVerified,
      createdAt: userRow.createdAt.toISOString(),
    },
    workspace: workspaceRow
      ? {
          id: workspaceRow.id,
          name: workspaceRow.name,
          plan: workspaceRow.plan,
          subscriptionStatus: workspaceRow.subscriptionStatus,
          billingInterval: workspaceRow.billingInterval,
          billingCurrency: workspaceRow.billingCurrency,
          accessExpiresAt: workspaceRow.accessExpiresAt.toISOString(),
          createdAt: workspaceRow.createdAt.toISOString(),
        }
      : null,
    profiles: profileRows.map((p) => ({
      id: p.id,
      slug: p.slug,
      displayName: p.displayName,
      bio: p.bio,
      theme: p.theme,
      seo: p.seo,
      settings: p.settings,
      trackingPixels: p.trackingPixels,
      liteLinkIds: p.liteLinkIds,
      blocks: (blocksByProfile.get(p.id) ?? []).map((b) => ({
        id: b.id,
        type: b.type,
        layout: b.layout,
        title: b.title,
        url: b.url,
        isHidden: b.isHidden,
        orderKey: b.orderKey,
        data: b.data,
      })),
    })),
    uploads: uploadRows.map((u) => ({
      id: u.id,
      publicUrl: u.publicUrl,
      mime: u.mime,
      size: u.size,
      status: u.status,
      createdAt: u.createdAt.toISOString(),
    })),
    promoGrants: grantRows.map((g) => ({
      source: g.source,
      plan: g.plan,
      durationDays: g.durationDays,
      grantedUntil: g.grantedUntil.toISOString(),
      createdAt: g.createdAt.toISOString(),
    })),
    analyticsHourlyRollups: rollupRows.map((r) => ({
      profileId: r.profileId,
      bucketHour: r.bucketHour.toISOString(),
      eventType: r.eventType,
      blockKey: r.blockKey,
      pageMode: r.pageMode,
      referrerHost: r.referrerHost,
      count: r.count,
    })),
  };

  // Build flat CSV export of profiles and blocks for easy spreadsheet import
  const csvLines: string[] = [
    ["profile_slug", "profile_name", "block_type", "block_layout", "block_title", "block_url", "is_hidden"].join(","),
  ];

  for (const p of bundle.profiles) {
    if (p.blocks.length === 0) {
      csvLines.push(
        [
          escapeCsvCell(p.slug),
          escapeCsvCell(p.displayName),
          "",
          "",
          "",
          "",
          "",
        ].join(",")
      );
      continue;
    }
    for (const b of p.blocks) {
      csvLines.push(
        [
          escapeCsvCell(p.slug),
          escapeCsvCell(p.displayName),
          escapeCsvCell(b.type),
          escapeCsvCell(b.layout),
          escapeCsvCell(b.title),
          escapeCsvCell(b.url ?? ""),
          escapeCsvCell(b.isHidden),
        ].join(",")
      );
    }
  }

  return {
    bundle,
    csv: csvLines.join("\n"),
  };
}

/**
 * Initiates a 30-day soft deletion (DPDP 2023 / GDPR):
 * - Marks users.deletedAt = now
 * - Revokes all active sessions immediately
 * - Takes owned profiles offline and purges edge cache tags
 */
export async function softDeleteUserAccount(
  db: Database,
  userId: string,
  now: Date = new Date()
): Promise<{ deletedAt: Date; hardDeleteAfter: Date }> {
  const env = getEnv();
  const hardDeleteAfter = new Date(
    now.getTime() + env.ACCOUNT_DELETION_GRACE_DAYS * DAY_MS
  );

  const ownedWorkspaces = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.ownerId, userId));

  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(users.id, userId));

    await tx.delete(sessions).where(eq(sessions.userId, userId));

    for (const ws of ownedWorkspaces) {
      await tx
        .update(profiles)
        .set({ isSuspended: true, isNoindex: true, updatedAt: now })
        .where(eq(profiles.workspaceId, ws.id));
    }
  });

  for (const ws of ownedWorkspaces) {
    await markWorkspaceProfilesDirty(db, ws.id);
  }

  return { deletedAt: now, hardDeleteAfter };
}

/**
 * Daily worker job: permanently deletes accounts whose soft-delete grace period has elapsed,
 * removing all associated Cloudflare R2 upload objects (original + variants) first.
 */
export async function purgeExpiredDeletedAccounts(
  options: {
    db?: Database;
    now?: Date;
    graceDays?: number;
    storage?: ObjectStorageAdapter | null;
  } = {}
): Promise<{ purgedUsers: number; deletedStorageObjects: number; storageErrors: number }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const graceDays = options.graceDays ?? env.ACCOUNT_DELETION_GRACE_DAYS;
  const cutoff = new Date(now.getTime() - graceDays * DAY_MS);

  const expiredUsers = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        isNotNull(users.deletedAt),
        lte(users.deletedAt, cutoff),
        ne(users.role, "ADMIN")
      )
    )
    .limit(100);

  if (expiredUsers.length === 0) {
    return { purgedUsers: 0, deletedStorageObjects: 0, storageErrors: 0 };
  }

  const storage =
    options.storage !== undefined
      ? options.storage
      : isStorageConfigured()
        ? createR2StorageAdapter()
        : null;

  let purgedUsers = 0;
  let deletedStorageObjects = 0;
  let storageErrors = 0;

  for (const u of expiredUsers) {
    const ownedWorkspaces = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.ownerId, u.id));

    const workspaceIds = ownedWorkspaces.map((w) => w.id);

    if (workspaceIds.length > 0 && storage) {
      const uploadRows = await db
        .select({ r2Key: uploads.r2Key, variants: uploads.variants })
        .from(uploads)
        .where(inArray(uploads.workspaceId, workspaceIds));

      const keysToDelete = new Set<string>();
      for (const up of uploadRows) {
        if (up.r2Key) keysToDelete.add(up.r2Key);
        if (up.variants && typeof up.variants === "object") {
          for (const variant of Object.values(up.variants)) {
            if (variant?.r2Key) keysToDelete.add(variant.r2Key);
          }
        }
      }

      for (const key of keysToDelete) {
        try {
          await storage.deleteObject(key);
          deletedStorageObjects += 1;
        } catch (error) {
          storageErrors += 1;
          logger.error(
            { err: error, key, userId: u.id },
            "Failed to delete R2 object during account hard-delete"
          );
        }
      }
    }

    for (const wsId of workspaceIds) {
      await markWorkspaceProfilesDirty(db, wsId);
    }

    await db.delete(users).where(eq(users.id, u.id));
    purgedUsers += 1;
  }

  logger.info(
    { purgedUsers, deletedStorageObjects, storageErrors },
    "Completed expired soft-deleted account hard purge"
  );

  return { purgedUsers, deletedStorageObjects, storageErrors };
}
