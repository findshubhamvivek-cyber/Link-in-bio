import { and, asc, eq, inArray, isNotNull, lte, ne } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import {
  aiEditSessions,
  aiUsageLedger,
  analyticsHourlyRollups,
  apiKeys,
  blocks,
  customDomains,
  espConnections,
  formSubmissions,
  instagramConnections,
  profiles,
  profileTabs,
  promoGrants,
  qrCodes,
  sessions,
  shortLinks,
  uploads,
  users,
  workspaces,
} from "@/db/schema";
import { cancelDodoSubscription } from "@/lib/billing/dodo";
import { markWorkspaceProfilesDirty } from "@/lib/billing/plans";
import { markDomainDirty } from "@/lib/cache/purge-batcher";
import {
  deleteCloudflareCustomHostname,
  invalidateCustomDomainCache,
} from "@/lib/domains/cloudflare-saas";
import { escapeFormulaSafeCsvCell } from "@/lib/forms/csv";
import { logger } from "@/lib/logger";
import { removeBlockSchedulePurgeJobs } from "@/lib/scheduling/schedule-purge";
import { sanitizeGateForClient, type PublicGateSummary } from "@/lib/schemas/bio";
import {
  createR2StorageAdapter,
  getPrivateFileBucket,
  isPrivateFileStorageConfigured,
  isStorageConfigured,
  type ObjectStorageAdapter,
} from "@/lib/storage/s3";

const DAY_MS = 24 * 60 * 60 * 1000;

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  return escapeFormulaSafeCsvCell(value);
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
    vcardConfig: unknown;
    trackingPixels: unknown;
    liteLinkIds: string[];
    tabs: Array<{
      id: string;
      slug: string;
      label: string;
      orderKey: string;
      isDefault: boolean;
      isVisible: boolean;
    }>;
    blocks: Array<{
      id: string;
      tabId: string | null;
      type: string;
      layout: string;
      title: string;
      url: string | null;
      isHidden: boolean;
      publishAt: string | null;
      unpublishAt: string | null;
      gate: PublicGateSummary | null;
      deletedAt: string | null;
      orderKey: string;
      data: unknown;
    }>;
  }>;
  formSubmissions: Array<{
    id: string;
    profileId: string;
    blockId: string;
    email: string | null;
    answers: Record<string, string>;
    sourceType: string;
    createdAt: string;
  }>;
  customDomains: Array<{
    id: string;
    hostname: string;
    targetType: string;
    status: string;
    profileId: string | null;
    createdAt: string;
  }>;
  shortLinks: Array<{
    id: string;
    code: string;
    title: string;
    destinationUrl: string;
    isActive: boolean;
    clickCount: number;
    createdAt: string;
  }>;
  qrCodes: Array<{
    id: string;
    name: string;
    isDynamic: boolean;
    shortCode: string | null;
    targetType: string;
    destinationUrl: string;
    scanCount: number;
    createdAt: string;
  }>;
  instagramConnections: Array<{
    id: string;
    profileId: string;
    igUserId: string;
    igUsername: string;
    autoSyncEnabled: boolean;
    lastSyncedAt: string | null;
    createdAt: string;
  }>;
  apiKeys: Array<{
    id: string;
    name: string;
    keyPrefix: string;
    scopes: string[];
    lastUsedAt: string | null;
    expiresAt: string | null;
    revokedAt: string | null;
    createdAt: string;
  }>;
  espConnections: Array<{
    id: string;
    profileId: string | null;
    provider: string;
    label: string;
    isEnabled: boolean;
    config: unknown;
    syncFormSubmissions: boolean;
    syncLeadGates: boolean;
    lastSyncedAt: string | null;
    createdAt: string;
  }>;
  aiEditSessions: Array<{
    id: string;
    profileId: string;
    prompt: string;
    status: string;
    summary: string;
    model: string;
    promptTokens: number;
    completionTokens: number;
    appliedAt: string | null;
    undoneAt: string | null;
    createdAt: string;
  }>;
  aiUsage: Array<{
    id: string;
    profileId: string | null;
    feature: string;
    model: string;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    periodKey: string;
    createdAt: string;
  }>;
  uploads: Array<{
    id: string;
    publicUrl: string;
    isPrivate: boolean;
    originalFilename: string | null;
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

  const tabRows =
    profileIds.length > 0
      ? await db
          .select()
          .from(profileTabs)
          .where(inArray(profileTabs.profileId, profileIds))
          .orderBy(asc(profileTabs.orderKey), asc(profileTabs.createdAt))
      : [];

  const submissionRows = workspaceRow
    ? await db
        .select()
        .from(formSubmissions)
        .where(eq(formSubmissions.workspaceId, workspaceRow.id))
        .orderBy(asc(formSubmissions.createdAt))
    : [];

  const customDomainRows = workspaceRow
    ? await db
        .select()
        .from(customDomains)
        .where(eq(customDomains.workspaceId, workspaceRow.id))
        .orderBy(asc(customDomains.createdAt))
    : [];

  const shortLinkRows = workspaceRow
    ? await db
        .select()
        .from(shortLinks)
        .where(eq(shortLinks.workspaceId, workspaceRow.id))
        .orderBy(asc(shortLinks.createdAt))
    : [];

  const qrCodeRows = workspaceRow
    ? await db
        .select()
        .from(qrCodes)
        .where(eq(qrCodes.workspaceId, workspaceRow.id))
        .orderBy(asc(qrCodes.createdAt))
    : [];

  const instagramRows = workspaceRow
    ? await db
        .select({
          id: instagramConnections.id,
          profileId: instagramConnections.profileId,
          igUserId: instagramConnections.igUserId,
          igUsername: instagramConnections.igUsername,
          autoSyncEnabled: instagramConnections.autoSyncEnabled,
          lastSyncedAt: instagramConnections.lastSyncedAt,
          createdAt: instagramConnections.createdAt,
        })
        .from(instagramConnections)
        .where(eq(instagramConnections.workspaceId, workspaceRow.id))
        .orderBy(asc(instagramConnections.createdAt))
    : [];

  const apiKeyRows = workspaceRow
    ? await db
        .select({
          id: apiKeys.id,
          name: apiKeys.name,
          keyPrefix: apiKeys.keyPrefix,
          scopes: apiKeys.scopes,
          lastUsedAt: apiKeys.lastUsedAt,
          expiresAt: apiKeys.expiresAt,
          revokedAt: apiKeys.revokedAt,
          createdAt: apiKeys.createdAt,
        })
        .from(apiKeys)
        .where(eq(apiKeys.workspaceId, workspaceRow.id))
        .orderBy(asc(apiKeys.createdAt))
    : [];

  const espConnectionRows = workspaceRow
    ? await db
        .select({
          id: espConnections.id,
          profileId: espConnections.profileId,
          provider: espConnections.provider,
          label: espConnections.label,
          isEnabled: espConnections.isEnabled,
          config: espConnections.config,
          syncFormSubmissions: espConnections.syncFormSubmissions,
          syncLeadGates: espConnections.syncLeadGates,
          lastSyncedAt: espConnections.lastSyncedAt,
          createdAt: espConnections.createdAt,
        })
        .from(espConnections)
        .where(eq(espConnections.workspaceId, workspaceRow.id))
        .orderBy(asc(espConnections.createdAt))
    : [];

  const aiEditSessionRows = workspaceRow
    ? await db
        .select({
          id: aiEditSessions.id,
          profileId: aiEditSessions.profileId,
          prompt: aiEditSessions.prompt,
          status: aiEditSessions.status,
          summary: aiEditSessions.summary,
          model: aiEditSessions.model,
          promptTokens: aiEditSessions.promptTokens,
          completionTokens: aiEditSessions.completionTokens,
          appliedAt: aiEditSessions.appliedAt,
          undoneAt: aiEditSessions.undoneAt,
          createdAt: aiEditSessions.createdAt,
        })
        .from(aiEditSessions)
        .where(eq(aiEditSessions.workspaceId, workspaceRow.id))
        .orderBy(asc(aiEditSessions.createdAt))
    : [];

  const aiUsageRows = workspaceRow
    ? await db
        .select({
          id: aiUsageLedger.id,
          profileId: aiUsageLedger.profileId,
          feature: aiUsageLedger.feature,
          model: aiUsageLedger.model,
          promptTokens: aiUsageLedger.promptTokens,
          completionTokens: aiUsageLedger.completionTokens,
          totalTokens: aiUsageLedger.totalTokens,
          periodKey: aiUsageLedger.periodKey,
          createdAt: aiUsageLedger.createdAt,
        })
        .from(aiUsageLedger)
        .where(eq(aiUsageLedger.workspaceId, workspaceRow.id))
        .orderBy(asc(aiUsageLedger.createdAt))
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

  const tabsByProfile = new Map<string, typeof tabRows>();
  for (const t of tabRows) {
    const list = tabsByProfile.get(t.profileId) ?? [];
    list.push(t);
    tabsByProfile.set(t.profileId, list);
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
      vcardConfig: p.vcardConfig,
      trackingPixels: p.trackingPixels,
      liteLinkIds: p.liteLinkIds,
      tabs: (tabsByProfile.get(p.id) ?? []).map((t) => ({
        id: t.id,
        slug: t.slug,
        label: t.label,
        orderKey: t.orderKey,
        isDefault: t.isDefault,
        isVisible: t.isVisible,
      })),
      blocks: (blocksByProfile.get(p.id) ?? []).map((b) => ({
        id: b.id,
        tabId: b.tabId,
        type: b.type,
        layout: b.layout,
        title: b.title,
        url: b.url,
        isHidden: b.isHidden,
        publishAt: b.publishAt ? b.publishAt.toISOString() : null,
        unpublishAt: b.unpublishAt ? b.unpublishAt.toISOString() : null,
        gate: sanitizeGateForClient(b.gateConfig),
        deletedAt: b.deletedAt ? b.deletedAt.toISOString() : null,
        orderKey: b.orderKey,
        data: b.data,
      })),
    })),
    formSubmissions: submissionRows.map((s) => ({
      id: s.id,
      profileId: s.profileId,
      blockId: s.blockId,
      email: s.email,
      answers: s.answers,
      sourceType: s.sourceType,
      createdAt: s.createdAt.toISOString(),
    })),
    customDomains: customDomainRows.map((d) => ({
      id: d.id,
      hostname: d.hostname,
      targetType: d.targetType,
      status: d.status,
      profileId: d.profileId,
      createdAt: d.createdAt.toISOString(),
    })),
    shortLinks: shortLinkRows.map((sl) => ({
      id: sl.id,
      code: sl.code,
      title: sl.title,
      destinationUrl: sl.destinationUrl,
      isActive: sl.isActive,
      clickCount: sl.clickCount,
      createdAt: sl.createdAt.toISOString(),
    })),
    qrCodes: qrCodeRows.map((qr) => ({
      id: qr.id,
      name: qr.name,
      isDynamic: qr.isDynamic,
      shortCode: qr.shortCode,
      targetType: qr.targetType,
      destinationUrl: qr.destinationUrl,
      scanCount: qr.scanCount,
      createdAt: qr.createdAt.toISOString(),
    })),
    instagramConnections: instagramRows.map((ig) => ({
      id: ig.id,
      profileId: ig.profileId,
      igUserId: ig.igUserId,
      igUsername: ig.igUsername,
      autoSyncEnabled: ig.autoSyncEnabled,
      lastSyncedAt: ig.lastSyncedAt ? ig.lastSyncedAt.toISOString() : null,
      createdAt: ig.createdAt.toISOString(),
    })),
    apiKeys: apiKeyRows.map((k) => ({
      id: k.id,
      name: k.name,
      keyPrefix: k.keyPrefix,
      scopes: k.scopes,
      lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
      expiresAt: k.expiresAt ? k.expiresAt.toISOString() : null,
      revokedAt: k.revokedAt ? k.revokedAt.toISOString() : null,
      createdAt: k.createdAt.toISOString(),
    })),
    espConnections: espConnectionRows.map((esp) => ({
      id: esp.id,
      profileId: esp.profileId,
      provider: esp.provider,
      label: esp.label,
      isEnabled: esp.isEnabled,
      config: esp.config,
      syncFormSubmissions: esp.syncFormSubmissions,
      syncLeadGates: esp.syncLeadGates,
      lastSyncedAt: esp.lastSyncedAt ? esp.lastSyncedAt.toISOString() : null,
      createdAt: esp.createdAt.toISOString(),
    })),
    aiEditSessions: aiEditSessionRows.map((sess) => ({
      id: sess.id,
      profileId: sess.profileId,
      prompt: sess.prompt,
      status: sess.status,
      summary: sess.summary,
      model: sess.model,
      promptTokens: sess.promptTokens,
      completionTokens: sess.completionTokens,
      appliedAt: sess.appliedAt ? sess.appliedAt.toISOString() : null,
      undoneAt: sess.undoneAt ? sess.undoneAt.toISOString() : null,
      createdAt: sess.createdAt.toISOString(),
    })),
    aiUsage: aiUsageRows.map((u) => ({
      id: u.id,
      profileId: u.profileId,
      feature: u.feature,
      model: u.model,
      promptTokens: u.promptTokens,
      completionTokens: u.completionTokens,
      totalTokens: u.totalTokens,
      periodKey: u.periodKey,
      createdAt: u.createdAt.toISOString(),
    })),
    uploads: uploadRows.map((u) => ({
      id: u.id,
      publicUrl: u.publicUrl,
      isPrivate: u.isPrivate,
      originalFilename: u.originalFilename,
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

  // Build flat CSV export of profiles and active blocks for easy spreadsheet import
  const csvLines: string[] = [
    ["profile_slug", "profile_name", "block_type", "block_layout", "block_title", "block_url", "is_hidden"].join(","),
  ];

  for (const p of bundle.profiles) {
    const activeBlocks = p.blocks.filter((b) => !b.deletedAt);
    if (activeBlocks.length === 0) {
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
    for (const b of activeBlocks) {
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
 * - Best-effort cancels any active Dodo Payments subscription immediately
 * - Marks users.deletedAt = now and revokes all active sessions
 * - Marks owned profiles noindex (preserving admin profiles.isSuspended strictly for moderation)
 * - Purges profile and custom domain edge cache tags
 */
export async function softDeleteUserAccount(
  db: Database,
  userId: string,
  now: Date = new Date(),
  options: {
    cancelSubscription?: (subscriptionId: string) => Promise<unknown>;
  } = {}
): Promise<{ deletedAt: Date; hardDeleteAfter: Date }> {
  const env = getEnv();
  const hardDeleteAfter = new Date(
    now.getTime() + env.ACCOUNT_DELETION_GRACE_DAYS * DAY_MS
  );

  const ownedWorkspaces = await db
    .select({
      id: workspaces.id,
      dodoSubscriptionId: workspaces.dodoSubscriptionId,
    })
    .from(workspaces)
    .where(eq(workspaces.ownerId, userId));

  const canCancelDodo = Boolean(options.cancelSubscription || env.DODO_API_KEY);
  const cancelFn =
    options.cancelSubscription ?? ((subscriptionId: string) => cancelDodoSubscription(subscriptionId));

  if (canCancelDodo) {
    for (const ws of ownedWorkspaces) {
      if (ws.dodoSubscriptionId) {
        await cancelFn(ws.dodoSubscriptionId).catch((err) => {
          logger.error(
            { err, userId, workspaceId: ws.id, dodoSubscriptionId: ws.dodoSubscriptionId },
            "Failed cancelling Dodo subscription during soft-delete; will retry before hard purge"
          );
        });
      }
    }
  }

  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(users.id, userId));

    await tx.delete(sessions).where(eq(sessions.userId, userId));

    for (const ws of ownedWorkspaces) {
      await tx
        .update(profiles)
        .set({ isNoindex: true, updatedAt: now })
        .where(eq(profiles.workspaceId, ws.id));
    }
  });

  for (const ws of ownedWorkspaces) {
    await markWorkspaceProfilesDirty(db, ws.id);
  }

  return { deletedAt: now, hardDeleteAfter };
}

/**
 * Self-service account recovery within the 30-day soft-delete grace window.
 * Preserves admin moderation (`profiles.isSuspended`) so abusers cannot clear suspension via delete+restore.
 */
export async function restoreSoftDeletedUserAccount(
  db: Database,
  userId: string,
  now: Date = new Date()
): Promise<{ restoredAt: Date }> {
  const env = getEnv();
  const [userRow] = await db
    .select({
      id: users.id,
      emailVerified: users.emailVerified,
      deletedAt: users.deletedAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!userRow) {
    throw new Error("Account not found.");
  }

  if (!userRow.deletedAt) {
    return { restoredAt: now };
  }

  const graceEndsAt = new Date(
    userRow.deletedAt.getTime() + env.ACCOUNT_DELETION_GRACE_DAYS * DAY_MS
  );
  if (now.getTime() > graceEndsAt.getTime()) {
    throw new Error("The recovery grace period for this account has expired.");
  }

  const ownedWorkspaces = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.ownerId, userId));

  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ deletedAt: null, updatedAt: now })
      .where(eq(users.id, userId));

    for (const ws of ownedWorkspaces) {
      await tx
        .update(profiles)
        .set({ isNoindex: !userRow.emailVerified, updatedAt: now })
        .where(and(eq(profiles.workspaceId, ws.id), eq(profiles.isSuspended, false)));
    }
  });

  for (const ws of ownedWorkspaces) {
    await markWorkspaceProfilesDirty(db, ws.id);
  }

  return { restoredAt: now };
}

/**
 * Daily worker job: permanently deletes accounts whose soft-delete grace period has elapsed,
 * cancelling any lingering Dodo subscriptions, removing scheduled BullMQ jobs, and deleting
 * Cloudflare R2 upload objects (public + private) and custom hostnames first.
 */
export async function purgeExpiredDeletedAccounts(
  options: {
    db?: Database;
    now?: Date;
    graceDays?: number;
    storage?: ObjectStorageAdapter | null;
    privateStorage?: ObjectStorageAdapter | null;
    cancelSubscription?: (subscriptionId: string) => Promise<unknown>;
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
    .orderBy(asc(users.deletedAt))
    .limit(env.ACCOUNT_HARD_DELETE_BATCH_SIZE);

  if (expiredUsers.length === 0) {
    return { purgedUsers: 0, deletedStorageObjects: 0, storageErrors: 0 };
  }

  const storage =
    options.storage !== undefined
      ? options.storage
      : isStorageConfigured()
        ? createR2StorageAdapter()
        : null;

  const privateStorage =
    options.privateStorage !== undefined
      ? options.privateStorage
      : isPrivateFileStorageConfigured()
        ? createR2StorageAdapter(undefined, getPrivateFileBucket())
        : null;

  const canCancelDodo = Boolean(options.cancelSubscription || env.DODO_API_KEY);
  const cancelFn =
    options.cancelSubscription ?? ((subscriptionId: string) => cancelDodoSubscription(subscriptionId));

  let purgedUsers = 0;
  let deletedStorageObjects = 0;
  let storageErrors = 0;

  for (const u of expiredUsers) {
    const ownedWorkspaces = await db
      .select({
        id: workspaces.id,
        dodoSubscriptionId: workspaces.dodoSubscriptionId,
      })
      .from(workspaces)
      .where(eq(workspaces.ownerId, u.id));

    const workspaceIds = ownedWorkspaces.map((w) => w.id);

    if (canCancelDodo) {
      for (const ws of ownedWorkspaces) {
        if (ws.dodoSubscriptionId) {
          await cancelFn(ws.dodoSubscriptionId).catch((err) => {
            logger.warn(
              { err, userId: u.id, workspaceId: ws.id, dodoSubscriptionId: ws.dodoSubscriptionId },
              "Failed cancelling Dodo subscription during hard-delete purge"
            );
          });
        }
      }
    }

    if (workspaceIds.length > 0) {
      const scheduledBlockRows = await db
        .select({
          id: blocks.id,
          publishAt: blocks.publishAt,
          unpublishAt: blocks.unpublishAt,
        })
        .from(blocks)
        .innerJoin(profiles, eq(profiles.id, blocks.profileId))
        .where(inArray(profiles.workspaceId, workspaceIds));

      for (const b of scheduledBlockRows) {
        if (b.publishAt || b.unpublishAt) {
          await removeBlockSchedulePurgeJobs(b.id).catch(() => undefined);
        }
      }

      const domainRows = await db
        .select({
          id: customDomains.id,
          hostname: customDomains.hostname,
          cfHostnameId: customDomains.cfHostnameId,
        })
        .from(customDomains)
        .where(inArray(customDomains.workspaceId, workspaceIds));

      for (const domain of domainRows) {
        if (domain.cfHostnameId) {
          await deleteCloudflareCustomHostname(domain.cfHostnameId).catch((error) => {
            logger.warn(
              { err: error, domainId: domain.id, hostname: domain.hostname },
              "Failed to delete Cloudflare custom hostname during account hard-delete"
            );
          });
        }
        await invalidateCustomDomainCache(domain.hostname).catch(() => undefined);
        await markDomainDirty({ domainId: domain.id });
      }
    }

    if (workspaceIds.length > 0 && (storage || privateStorage)) {
      const uploadRows = await db
        .select({
          r2Key: uploads.r2Key,
          variants: uploads.variants,
          isPrivate: uploads.isPrivate,
        })
        .from(uploads)
        .where(inArray(uploads.workspaceId, workspaceIds));

      const publicKeys = new Set<string>();
      const privateKeys = new Set<string>();
      for (const up of uploadRows) {
        if (up.isPrivate) {
          if (up.r2Key) privateKeys.add(up.r2Key);
        } else {
          if (up.r2Key) publicKeys.add(up.r2Key);
          if (up.variants && typeof up.variants === "object") {
            for (const variant of Object.values(up.variants)) {
              if (variant?.r2Key) publicKeys.add(variant.r2Key);
            }
          }
        }
      }

      if (storage) {
        for (const key of publicKeys) {
          try {
            await storage.deleteObject(key);
            deletedStorageObjects += 1;
          } catch (error) {
            storageErrors += 1;
            logger.error(
              { err: error, key, userId: u.id },
              "Failed to delete public R2 object during account hard-delete"
            );
          }
        }
      }

      if (privateStorage) {
        for (const key of privateKeys) {
          try {
            await privateStorage.deleteObject(key);
            deletedStorageObjects += 1;
          } catch (error) {
            storageErrors += 1;
            logger.error(
              { err: error, key, userId: u.id },
              "Failed to delete private R2 object during account hard-delete"
            );
          }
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
