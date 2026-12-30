import "dotenv/config";
import { eq, inArray } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as beaconPost } from "@/app/api/e/route";
import { handlePublicFileDownload } from "@/app/api/public/files/[blockId]/route";
import { handlePublicFormSubmit } from "@/app/api/public/forms/[blockId]/submit/route";
import { POST as dodoWebhookPost } from "@/app/api/webhooks/dodo/route";
import { handleCustomHostRequest } from "@/app/custom-host/route";
import { getEnv, resetEnvCacheForTests } from "@/config/env";
import { closeDb, getDb, type Database } from "@/db";
import {
  adminAuditLog,
  analyticsHourlyRollups,
  billingWebhookEvents,
  blocks,
  customDomains,
  featureFlags,
  instagramConnections,
  profiles,
  promoGrants,
  prospectClaims,
  prospectImportBatches,
  qrCodes,
  shortLinks,
  uploads,
  users,
  workspaceMembers,
  workspaces,
} from "@/db/schema";
import { flushAnalyticsEventsBatch, getProfileAnalytics } from "@/lib/analytics/pipeline";
import { signStandardWebhookPayload } from "@/lib/billing/dodo";
import { computeBillingEligibility } from "@/lib/billing/plans";
import {
  applyLiveDodoSubscriptionState,
  setDodoSubscriptionFetcherForTests,
} from "@/lib/billing/webhooks";
import {
  restoreSoftDeletedUserAccount,
  softDeleteUserAccount,
} from "@/lib/compliance/hard-delete";
import { invalidateCustomDomainCache } from "@/lib/domains/cloudflare-saas";
import { handlePublicGateUnlock } from "@/lib/gates/unlock";
import {
  createBulkProspectImportBatch,
  getBulkImportExportCsv,
  parseBulkProspectCsv,
  processBulkProspectImportBatch,
  recoverStaleBulkImportBatches,
} from "@/lib/growth/bulk-prospects";
import { reverseProspectClaim } from "@/lib/growth/claim-reversal";
import { createProspectPage } from "@/lib/growth/claim-service";
import {
  consumeInstagramOAuthState,
  createInstagramOAuthAuthorizeUrl,
  syncInstagramProfile,
} from "@/lib/integrations/instagram";
import { handleDynamicQrRedirect } from "@/lib/qr/generator";
import { closeRedis, getCacheRedis, getQueueRedis } from "@/lib/redis";
import { renderPublicBioHtml } from "@/lib/renderer/html";
import { renderBioResponseForSlug } from "@/lib/renderer/serve-bio";
import { createDefaultTheme } from "@/lib/schemas/bio";
import { handleShortLinkRedirect } from "@/lib/shortlinks/service";
import type { ObjectStorageAdapter } from "@/lib/storage/s3";
import { encryptSecret } from "@/lib/trust/encryption";
import { invalidateFeatureFlagCache } from "@/lib/trust/feature-flags";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { closeQueues } from "@/worker/queues";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("v1.0 Phase 4 & v1.1 Production Audit Hardening Regressions", () => {
  const createdUserIds: string[] = [];
  const createdWebhookIds: string[] = [];
  const createdHostnames: string[] = [];
  const createdBatchIds: string[] = [];
  const createdProfileIds: string[] = [];
  const createdQueueKeys: string[] = [];
  const createdCacheKeys: string[] = [];

  const originalEnv = {
    DODO_WEBHOOK_SECRET: process.env.DODO_WEBHOOK_SECRET,
    TOKEN_ENCRYPTION_KEY: process.env.TOKEN_ENCRYPTION_KEY,
    META_APP_ID: process.env.META_APP_ID,
    META_APP_SECRET: process.env.META_APP_SECRET,
  };

  const testDodoSecret = "whsec_YXVkaXRfaGFyZGVuaW5nX3NlY3JldF8yMDI2";
  const testEncryptionKey = "a".repeat(64);

  beforeAll(async () => {
    await ensureSeeded();
    process.env.DODO_WEBHOOK_SECRET = testDodoSecret;
    process.env.TOKEN_ENCRYPTION_KEY = testEncryptionKey;
    process.env.META_APP_ID = process.env.META_APP_ID || "test-meta-app-id";
    process.env.META_APP_SECRET = process.env.META_APP_SECRET || "test-meta-app-secret";
    resetEnvCacheForTests();
  });

  afterAll(async () => {
    setDodoSubscriptionFetcherForTests(null);
    const db = getDb();
    const cacheRedis = getCacheRedis();
    const queueRedis = getQueueRedis();

    for (const host of createdHostnames) {
      await invalidateCustomDomainCache(host, cacheRedis);
    }
    for (const key of createdQueueKeys) {
      await queueRedis.del(key);
    }
    for (const key of createdCacheKeys) {
      await cacheRedis.del(key);
    }
    if (createdWebhookIds.length > 0) {
      await db
        .delete(billingWebhookEvents)
        .where(inArray(billingWebhookEvents.webhookId, createdWebhookIds));
    }
    if (createdBatchIds.length > 0) {
      await db
        .delete(prospectImportBatches)
        .where(inArray(prospectImportBatches.id, createdBatchIds));
    }
    if (createdProfileIds.length > 0) {
      await db.delete(prospectClaims).where(inArray(prospectClaims.profileId, createdProfileIds));
      await db.delete(profiles).where(inArray(profiles.id, createdProfileIds));
    }
    if (createdUserIds.length > 0) {
      await db
        .delete(prospectClaims)
        .where(inArray(prospectClaims.createdByAdminId, createdUserIds));
      await db.delete(adminAuditLog).where(inArray(adminAuditLog.adminId, createdUserIds));
    }
    await cleanupUsersByIds(createdUserIds);

    for (const [key, val] of Object.entries(originalEnv)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
    resetEnvCacheForTests();
    await closeQueues();
    await closeRedis();
    await closeDb();
  });

  async function seedUserWithWorkspace(options: {
    prefix: string;
    role?: "USER" | "ADMIN";
    plan?: "STARTER" | "PRO";
    status?: "TRIALING" | "PROMO" | "ACTIVE" | "ON_HOLD" | "LITE";
    accessExpiresAt?: Date;
    dodoSubscriptionId?: string | null;
  }) {
    const db = getDb();
    const id = uniqueTestId(options.prefix);
    const userId = `u-${id}`;
    const email = `${id}@example.com`;
    const slug = `${id}-bio`;

    await db.insert(users).values({
      id: userId,
      name: `Audit ${options.prefix}`,
      email,
      emailVerified: true,
      role: options.role ?? "USER",
      timezone: "UTC",
    });
    createdUserIds.push(userId);

    const plan = options.plan ?? "PRO";
    const [ws] = await db
      .insert(workspaces)
      .values({
        name: `Studio ${id}`,
        ownerId: userId,
        plan,
        subscriptionStatus: options.status ?? "ACTIVE",
        accessExpiresAt: options.accessExpiresAt ?? new Date(Date.now() + 30 * DAY_MS),
        dodoSubscriptionId: options.dodoSubscriptionId ?? null,
        profileLimit: plan === "PRO" ? 5 : 1,
      })
      .returning();

    await db.insert(workspaceMembers).values({
      workspaceId: ws.id,
      userId,
      role: "OWNER",
    });

    const [profile] = await db
      .insert(profiles)
      .values({
        workspaceId: ws.id,
        slug,
        displayName: `Audit ${options.prefix}`,
        bio: "Audit test profile",
        theme: createDefaultTheme(),
        isNoindex: false,
      })
      .returning();

    const ctx = await createTRPCContext({
      headers: new Headers(),
      skipRateLimit: true,
      userOverride: {
        id: userId,
        email,
        name: `Audit ${options.prefix}`,
        emailVerified: true,
        role: options.role ?? "USER",
        timezone: "UTC",
        twoFactorEnabled: false,
      },
    });

    return {
      userId,
      email,
      slug,
      workspace: ws,
      profile,
      caller: createCaller(ctx),
    };
  }

  function buildSignedDodoRequest(webhookId: string, bodyObj: Record<string, unknown>): Request {
    const rawBody = JSON.stringify(bodyObj);
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = signStandardWebhookPayload({
      webhookId,
      webhookTimestamp: ts,
      rawBody,
      secret: testDodoSecret,
    });
    return new Request("http://localhost:3000/api/webhooks/dodo", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "webhook-id": webhookId,
        "webhook-timestamp": ts,
        "webhook-signature": sig,
      },
      body: rawBody,
    });
  }

  it("Test 1: hardens Dodo webhook retries, pending/refund/dispute transitions, pay-early cancel, and soft-delete restore", async () => {
    const db = getDb();
    const env = getEnv();
    const now = new Date();
    const subId = uniqueTestId("sub");
    const seeded = await seedUserWithWorkspace({
      prefix: "bill",
      plan: "STARTER",
      status: "TRIALING",
      accessExpiresAt: new Date(now.getTime() + 10 * DAY_MS),
      dodoSubscriptionId: null,
    });

    // 1a. Oversized webhook body is rejected with 413 before signature/JSON parsing
    const oversizedWh = await dodoWebhookPost(
      new Request("http://localhost:3000/api/webhooks/dodo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "x".repeat(env.WEBHOOK_MAX_BODY_BYTES + 1024),
      })
    );
    expect(oversizedWh.status).toBe(413);

    // 1b. Transient Dodo API failure returns 500 without burning webhookId; retry succeeds (200)
    const retryWhId = uniqueTestId("wh_retry");
    createdWebhookIds.push(retryWhId);
    let callCount = 0;
    setDodoSubscriptionFetcherForTests(async () => {
      callCount += 1;
      if (callCount === 1) {
        throw new Error("Simulated transient Dodo 503");
      }
      return {
        subscriptionId: subId,
        customerId: "cus_audit_1",
        productId: null,
        status: "active",
        nextBillingDate: new Date(now.getTime() + 30 * DAY_MS),
        expiresAt: new Date(now.getTime() + 30 * DAY_MS),
        cancelledAt: null,
        currency: "USD",
        metadata: { workspace_id: seeded.workspace.id, plan: "PRO", interval: "MONTHLY" },
      };
    });

    const activateBody = {
      type: "subscription.active",
      data: {
        subscription_id: subId,
        metadata: { workspace_id: seeded.workspace.id, plan: "PRO" },
      },
    };

    const failRes = await dodoWebhookPost(buildSignedDodoRequest(retryWhId, activateBody));
    expect(failRes.status).toBe(500);
    const [unburned] = await db
      .select({ id: billingWebhookEvents.id })
      .from(billingWebhookEvents)
      .where(eq(billingWebhookEvents.webhookId, retryWhId));
    expect(unburned).toBeUndefined();

    const retryRes = await dodoWebhookPost(buildSignedDodoRequest(retryWhId, activateBody));
    expect(retryRes.status).toBe(200);
    const [wsActive] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, seeded.workspace.id));
    expect(wsActive.subscriptionStatus).toBe("ACTIVE");
    expect(wsActive.plan).toBe("PRO");
    expect(wsActive.profileLimit).toBe(5);

    // 1c. status: "pending" snapshot never escalates plan/profileLimit/accessExpiresAt
    const starterSeed = await seedUserWithWorkspace({
      prefix: "pend",
      plan: "STARTER",
      status: "LITE",
      accessExpiresAt: new Date(now.getTime() - DAY_MS),
    });
    await applyLiveDodoSubscriptionState({
      db,
      workspaceId: starterSeed.workspace.id,
      now,
      snapshot: {
        subscriptionId: uniqueTestId("sub_pend"),
        customerId: "cus_pend",
        productId: null,
        status: "pending",
        nextBillingDate: new Date(now.getTime() + 365 * DAY_MS),
        expiresAt: new Date(now.getTime() + 365 * DAY_MS),
        cancelledAt: null,
        currency: "USD",
        metadata: { workspace_id: starterSeed.workspace.id, plan: "PRO" },
      },
    });
    const [wsStillStarter] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, starterSeed.workspace.id));
    expect(wsStillStarter.plan).toBe("STARTER");
    expect(wsStillStarter.profileLimit).toBe(1);
    expect(wsStillStarter.subscriptionStatus).toBe("LITE");

    // 1d. refund.failed does NOT set disputeFlaggedAt or downgrade; dispute.opened locks checkout
    const refundFailWhId = uniqueTestId("wh_ref_fail");
    createdWebhookIds.push(refundFailWhId);
    const refFailRes = await dodoWebhookPost(
      buildSignedDodoRequest(refundFailWhId, {
        type: "refund.failed",
        data: { subscription_id: subId, metadata: { workspace_id: seeded.workspace.id } },
      })
    );
    expect(refFailRes.status).toBe(200);
    const [wsAfterRefFail] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, seeded.workspace.id));
    expect(wsAfterRefFail.subscriptionStatus).toBe("ACTIVE");
    expect(wsAfterRefFail.disputeFlaggedAt).toBeNull();

    const disputeWhId = uniqueTestId("wh_dispute");
    createdWebhookIds.push(disputeWhId);
    const disputeRes = await dodoWebhookPost(
      buildSignedDodoRequest(disputeWhId, {
        type: "dispute.opened",
        data: { subscription_id: subId, metadata: { workspace_id: seeded.workspace.id } },
      })
    );
    expect(disputeRes.status).toBe(200);
    const [wsDisputed] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, seeded.workspace.id));
    expect(wsDisputed.subscriptionStatus).toBe("LITE");
    expect(wsDisputed.disputeFlaggedAt).not.toBeNull();
    const elig = computeBillingEligibility(wsDisputed, now);
    expect(elig.canCheckout).toBe(false);
    expect(elig.reason).toBe("DISPUTE_BLOCKED");

    // 1e. Pay-early cancellation preserves remaining active promoGrants window (PROMO)
    const promoExpiry = new Date(now.getTime() + 60 * DAY_MS);
    await db.insert(promoGrants).values({
      workspaceId: starterSeed.workspace.id,
      userId: starterSeed.userId,
      source: "COUPON",
      plan: "PRO",
      durationDays: 60,
      grantedUntil: promoExpiry,
    });
    await applyLiveDodoSubscriptionState({
      db,
      workspaceId: starterSeed.workspace.id,
      now,
      snapshot: {
        subscriptionId: uniqueTestId("sub_cancel"),
        customerId: "cus_pend",
        productId: null,
        status: "cancelled",
        nextBillingDate: null,
        expiresAt: new Date(now.getTime() - 1000),
        cancelledAt: now,
        currency: "USD",
        metadata: { workspace_id: starterSeed.workspace.id },
      },
    });
    const [wsPromoRestored] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, starterSeed.workspace.id));
    expect(wsPromoRestored.subscriptionStatus).toBe("PROMO");
    expect(wsPromoRestored.plan).toBe("PRO");

    // 1f. softDeleteUserAccount cancels Dodo sub, serves 451 without setting isSuspended; restore preserves admin suspension
    const [suspendedProfile] = await db
      .insert(profiles)
      .values({
        workspaceId: seeded.workspace.id,
        slug: `${uniqueTestId("susp")}-bio`,
        displayName: "Admin Suspended",
        bio: "Moderated",
        theme: createDefaultTheme(),
        isSuspended: true,
        isNoindex: true,
      })
      .returning();

    const cancelledSubs: string[] = [];
    await softDeleteUserAccount(db, seeded.userId, now, {
      cancelSubscription: async (id) => {
        cancelledSubs.push(id);
      },
    });
    expect(cancelledSubs).toEqual([subId]);

    const [deletedProf] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, seeded.profile.id));
    expect(deletedProf.isSuspended).toBe(false);

    const publicResDeleted = await renderBioResponseForSlug(seeded.slug, { db, now });
    expect(publicResDeleted.status).toBe(451);

    await restoreSoftDeletedUserAccount(db, seeded.userId, now);
    const [restoredNormal] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, seeded.profile.id));
    const [restoredSuspended] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, suspendedProfile.id));
    expect(restoredNormal.isNoindex).toBe(false);
    expect(restoredSuspended.isSuspended).toBe(true);

    const publicResRestored = await renderBioResponseForSlug(seeded.slug, { db, now });
    expect(publicResRestored.status).toBe(200);
  });

  it("Test 2: hardens analytics beacon size cap, Redis rollback on DB error, IDOR scoping, gate redaction, and shortlink/QR rollups", async () => {
    const db = getDb();
    const env = getEnv();
    const queueRedis = getQueueRedis();
    const now = new Date();

    const ownerA = await seedUserWithWorkspace({ prefix: "anaA", status: "ACTIVE" });
    const ownerB = await seedUserWithWorkspace({ prefix: "anaB", status: "ACTIVE" });

    // 2a. /api/e drops oversized beacon payloads (> ANALYTICS_BEACON_MAX_BYTES) without enqueuing to Redis
    const beforeLen = await queueRedis.llen(env.ANALYTICS_REDIS_LIST_KEY);
    const hugeBody = JSON.stringify({
      p: ownerA.profile.id,
      t: "v",
      pad: "x".repeat(env.ANALYTICS_BEACON_MAX_BYTES + 256),
    });
    const oversizedRes = await beaconPost(
      new Request("http://localhost:3000/api/e", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36",
          "x-forwarded-for": "198.51.100.41",
        },
        body: hugeBody,
      })
    );
    expect(oversizedRes.status).toBe(204);
    const afterLen = await queueRedis.llen(env.ANALYTICS_REDIS_LIST_KEY);
    expect(afterLen).toBe(beforeLen);

    // 2b. flushAnalyticsEventsBatch re-queues events back to Redis if DB persistence fails
    const testListKey = `test:analytics:${uniqueTestId("q")}`;
    createdQueueKeys.push(testListKey);
    const sampleEvent = JSON.stringify({
      profileId: ownerA.profile.id,
      eventType: "VIEW",
      blockId: null,
      pageMode: "FULL",
      referrerHost: "direct",
      countryCode: "US",
      deviceType: "desktop",
      occurredAt: now.toISOString(),
    });
    await queueRedis.rpush(testListKey, sampleEvent);

    const failingDb = {
      select: () => {
        throw new Error("Simulated Postgres connection drop");
      },
    } as unknown as Database;

    await expect(
      flushAnalyticsEventsBatch({
        db: failingDb,
        queueRedis,
        listKey: testListKey,
        now,
      })
    ).rejects.toThrow(/Simulated Postgres connection drop/);

    const requeuedLen = await queueRedis.llen(testListKey);
    expect(requeuedLen).toBe(1);

    // 2c. getProfileAnalytics blocks cross-tenant topLinks IDOR, redacts gated URLs, and aggregates shortlinkClicks & qrScans
    const [gatedBlockA] = await db
      .insert(blocks)
      .values({
        profileId: ownerA.profile.id,
        type: "LINK",
        layout: "button",
        title: "VIP Vault",
        url: "https://secret.example.org/private-asset",
        gateConfig: { v: 1, type: "password", passwordHash: "scrypt$00$00" },
        orderKey: "000001",
        data: { v: 1, openInNewTab: true },
      })
      .returning();

    const [foreignBlockB] = await db
      .insert(blocks)
      .values({
        profileId: ownerB.profile.id,
        type: "LINK",
        layout: "button",
        title: "Foreign Secret Title",
        url: "https://foreign.example.org/secret",
        orderKey: "000001",
        data: { v: 1, openInNewTab: true },
      })
      .returning();

    const bucketHour = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours())
    );
    await db.insert(analyticsHourlyRollups).values([
      {
        profileId: ownerA.profile.id,
        bucketHour,
        eventType: "CLICK",
        blockKey: gatedBlockA.id,
        pageMode: "FULL",
        referrerHost: "direct",
        count: 4,
      },
      {
        profileId: ownerA.profile.id,
        bucketHour,
        eventType: "CLICK",
        blockKey: foreignBlockB.id,
        pageMode: "FULL",
        referrerHost: "direct",
        count: 9,
      },
      {
        profileId: ownerA.profile.id,
        bucketHour,
        eventType: "SHORTLINK_CLICK",
        blockKey: "",
        pageMode: "FULL",
        referrerHost: "direct",
        count: 5,
      },
      {
        profileId: ownerA.profile.id,
        bucketHour,
        eventType: "QR_SCAN",
        blockKey: "",
        pageMode: "FULL",
        referrerHost: "direct",
        count: 3,
      },
    ]);

    const summary = await getProfileAnalytics({
      db,
      profileId: ownerA.profile.id,
      days: 7,
      timezone: "UTC",
      isLite: false,
      now,
    });

    expect(summary.totals.shortlinkClicks).toBe(5);
    expect(summary.totals.qrScans).toBe(3);
    expect(summary.dailySeries.reduce((acc, d) => acc + d.shortlinkClicks, 0)).toBe(5);
    expect(summary.dailySeries.reduce((acc, d) => acc + d.qrScans, 0)).toBe(3);

    // Foreign block ID is completely omitted (zero cross-tenant IDOR)
    expect(summary.topLinks.find((l) => l.blockId === foreignBlockB.id)).toBeUndefined();
    // Gated block URL is redacted to null
    const gatedMetric = summary.topLinks.find((l) => l.blockId === gatedBlockA.id);
    expect(gatedMetric).toBeDefined();
    expect(gatedMetric?.url).toBeNull();
  });

  it("Test 3: enforces hidden tab/folder isolation, folder tabId cascade, disposable lead emails, filename redaction, and Turnstile markup", async () => {
    const db = getDb();
    const now = new Date();
    const seeded = await seedUserWithWorkspace({ prefix: "p12", status: "ACTIVE" });

    // Create default tab and a hidden second tab
    const defaultTab = await seeded.caller.tab.create({
      profileId: seeded.profile.id,
      label: "Main",
      slug: "main",
      isVisible: true,
    });
    const hiddenTab = await seeded.caller.tab.create({
      profileId: seeded.profile.id,
      label: "Secret Tab",
      slug: "secret-tab",
      isVisible: false,
    });

    // Create a block on the hidden tab and ensure it NEVER leaks on default tab SSR HTML
    const hiddenTabLink = await seeded.caller.block.create({
      profileId: seeded.profile.id,
      tabId: hiddenTab.id,
      type: "LINK",
      title: "HIDDEN_TAB_LEAK_SENTINEL",
      url: "https://example.org/hidden-tab-only",
      data: { v: 1, openInNewTab: true },
    });

    const defaultHtmlRes = await renderBioResponseForSlug(seeded.slug, { db, now });
    const defaultHtml = await defaultHtmlRes.text();
    expect(defaultHtml).not.toContain("HIDDEN_TAB_LEAK_SENTINEL");

    // Folder tabId cascade: move folder from defaultTab -> hiddenTab and verify child moves too
    const folder = await seeded.caller.block.create({
      profileId: seeded.profile.id,
      tabId: defaultTab.id,
      type: "FOLDER",
      title: "Resources Folder",
      data: { v: 1, style: "accordion", defaultOpen: true },
    });
    const childLink = await seeded.caller.block.create({
      profileId: seeded.profile.id,
      parentFolderId: folder.id,
      type: "LINK",
      title: "Child Link",
      url: "https://example.org/child-resource",
      data: { v: 1, openInNewTab: true },
      gateConfig: { type: "lead", leadPrompt: "Enter email" },
    });

    await seeded.caller.block.update({
      blockId: folder.id,
      tabId: hiddenTab.id,
    });
    const [reloadedChild] = await db.select().from(blocks).where(eq(blocks.id, childLink.id));
    expect(reloadedChild.tabId).toBe(hiddenTab.id);

    // Public unlock, file download, and form submit return 404 inside hidden tab or hidden folder
    const unlockHiddenTabRes = await handlePublicGateUnlock(
      new Request("http://localhost:3000/api/public/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blockId: childLink.id, email: "valid@gmail.com" }),
      }),
      { db, now, skipRateLimit: true }
    );
    expect(unlockHiddenTabRes.status).toBe(404);

    // Create a hidden folder on defaultTab with FILE_DOWNLOAD & FORM children
    const hiddenFolder = await seeded.caller.block.create({
      profileId: seeded.profile.id,
      tabId: defaultTab.id,
      type: "FOLDER",
      title: "Hidden Folder",
      data: { v: 1, style: "accordion", defaultOpen: false },
    });
    await seeded.caller.block.update({
      blockId: hiddenFolder.id,
      isHidden: true,
    });

    const [privateUpload] = await db
      .insert(uploads)
      .values({
        workspaceId: seeded.workspace.id,
        uploadedByUserId: seeded.userId,
        r2Key: `private/${seeded.workspace.id}/secret-blueprint.pdf`,
        publicUrl: `https://files.example.org/private/secret-blueprint.pdf`,
        isPrivate: true,
        originalFilename: "TOP_SECRET_BLUEPRINT_2026.pdf",
        mime: "application/pdf",
        size: 12000,
        status: "READY",
      })
      .returning();

    const [hiddenFileBlock] = await db
      .insert(blocks)
      .values({
        profileId: seeded.profile.id,
        tabId: defaultTab.id,
        parentFolderId: hiddenFolder.id,
        type: "FILE_DOWNLOAD",
        layout: "button",
        title: "Hidden File",
        fileUploadId: privateUpload.id,
        orderKey: "000010",
        data: { v: 1, buttonLabel: "Download" },
      })
      .returning();

    const [hiddenFormBlock] = await db
      .insert(blocks)
      .values({
        profileId: seeded.profile.id,
        tabId: defaultTab.id,
        parentFolderId: hiddenFolder.id,
        type: "FORM",
        layout: "card",
        title: "Hidden Form",
        orderKey: "000011",
        data: {
          v: 1,
          submitLabel: "Send",
          successMessage: "Done",
          notifyCreatorEmail: false,
          fields: [{ id: "email", label: "Email", type: "email", required: true }],
        },
      })
      .returning();

    const hiddenFileRes = await handlePublicFileDownload(
      new Request(`http://localhost:3000/api/public/files/${hiddenFileBlock.id}`),
      hiddenFileBlock.id,
      {
        db,
        now,
        skipRateLimit: true,
        signer: async () => ({
          downloadUrl: "https://signed.example.org/file",
          expiresInSeconds: 60,
        }),
      }
    );
    expect(hiddenFileRes.status).toBe(404);

    const hiddenFormRes = await handlePublicFormSubmit(
      new Request(`http://localhost:3000/api/public/forms/${hiddenFormBlock.id}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: { email: "user@gmail.com" } }),
      }),
      hiddenFormBlock.id,
      { db, now, skipRateLimit: true }
    );
    expect(hiddenFormRes.status).toBe(404);

    // Move childLink back to visible defaultTab via folder move -> test LEAD gate rejects disposable email
    await seeded.caller.block.update({ blockId: folder.id, tabId: defaultTab.id });
    const disposableUnlockRes = await handlePublicGateUnlock(
      new Request("http://localhost:3000/api/public/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blockId: childLink.id, email: "spam@mailinator.com" }),
      }),
      { db, now, skipRateLimit: true }
    );
    expect(disposableUnlockRes.status).toBe(400);

    // Gated FILE_DOWNLOAD omits original filename in public SSR HTML & Turnstile markup renders on FORM blocks
    const [visibleGatedFile] = await db
      .insert(blocks)
      .values({
        profileId: seeded.profile.id,
        tabId: defaultTab.id,
        type: "FILE_DOWNLOAD",
        layout: "button",
        title: "Protected Blueprint",
        fileUploadId: privateUpload.id,
        gateConfig: { v: 1, type: "password", passwordHash: "scrypt$00$00" },
        orderKey: "000012",
        data: { v: 1, buttonLabel: "Unlock file" },
      })
      .returning();

    const gatedHtml = renderPublicBioHtml({
      appName: "Linklease",
      publicBaseUrl: "http://localhost:3000",
      mode: "FULL",
      liteMaxLinks: getEnv().LITE_MAX_LINKS,
      isNoindex: false,
      turnstileSiteKey: "0x4AAAAAAATestSiteKey",
      turnstileScriptUrl: "https://challenges.cloudflare.com/turnstile/v0/api.js",
      profile: {
        id: seeded.profile.id,
        slug: seeded.slug,
        displayName: "Audit Creator",
        bio: "Testing gates",
        avatarUrl: null,
        theme: createDefaultTheme(),
        liteLinkIds: [],
        showShareButton: true,
        showReportLink: true,
      },
      blocks: [
        {
          id: visibleGatedFile.id,
          tabId: defaultTab.id,
          parentFolderId: null,
          type: "FILE_DOWNLOAD",
          layout: "button",
          title: "Protected Blueprint",
          url: null,
          thumbnailUrl: null,
          fileUploadId: privateUpload.id,
          fileMeta: {
            filename: "TOP_SECRET_BLUEPRINT_2026.pdf",
            size: 12000,
            mime: "application/pdf",
          },
          customStyles: null,
          gate: { type: "password" },
          isHidden: false,
          data: { v: 1, buttonLabel: "Unlock file" },
        },
        {
          id: hiddenTabLink.id,
          tabId: defaultTab.id,
          parentFolderId: null,
          type: "FORM",
          layout: "card",
          title: "Contact",
          url: null,
          thumbnailUrl: null,
          customStyles: null,
          isHidden: false,
          data: {
            v: 1,
            submitLabel: "Send",
            successMessage: "Thanks",
            notifyCreatorEmail: false,
            fields: [{ id: "email", label: "Email", type: "email", required: true }],
          },
        },
      ],
    });

    expect(gatedHtml).not.toContain("TOP_SECRET_BLUEPRINT_2026.pdf");
    expect(gatedHtml).toContain("Protected file");
    expect(gatedHtml).toContain("cf-turnstile");
    expect(gatedHtml).toContain("0x4AAAAAAATestSiteKey");
  });

  it("Test 4: enforces Pro domain downgrade, custom-domain relative links, BLOCK/SHORTLINK QR routing, bot/dedup counters, contrast & loop blocks, and Lite masking", async () => {
    const db = getDb();
    const env = getEnv();
    const cacheRedis = getCacheRedis();
    const now = new Date();
    const seeded = await seedUserWithWorkspace({
      prefix: "p3dom",
      plan: "PRO",
      status: "ACTIVE",
    });

    // Enable vCard + add 2 tabs to verify custom-domain root-relative links (/work and /vcf)
    await seeded.caller.profile.update({
      profileId: seeded.profile.id,
      vcardConfig: { enabled: true, fullName: "Audit Creator", email: "hi@example.org" },
    });
    await seeded.caller.tab.create({
      profileId: seeded.profile.id,
      label: "Home",
      slug: "home",
      isVisible: true,
    });
    await seeded.caller.tab.create({
      profileId: seeded.profile.id,
      label: "Work",
      slug: "work",
      isVisible: true,
    });

    const profileHost = `${seeded.slug}.example.org`;
    const shortHost = `go-${seeded.slug}.example.org`;
    createdHostnames.push(profileHost, shortHost);

    const cnameTarget = env.CF_SAAS_FALLBACK_ORIGIN || "edge.example.org";
    const [profileDomain] = await db
      .insert(customDomains)
      .values({
        workspaceId: seeded.workspace.id,
        profileId: seeded.profile.id,
        hostname: profileHost,
        targetType: "PROFILE",
        status: "ACTIVE",
        sslStatus: "active",
        cnameTarget,
      })
      .returning();

    const [shortDomain] = await db
      .insert(customDomains)
      .values({
        workspaceId: seeded.workspace.id,
        profileId: null,
        hostname: shortHost,
        targetType: "SHORTLINK",
        status: "ACTIVE",
        sslStatus: "active",
        cnameTarget,
      })
      .returning();

    // Custom-domain SSR HTML emits root-relative /work and /vcf (not /<slug>/work)
    const customHtmlRes = await handleCustomHostRequest(
      new Request(`https://${profileHost}/`, {
        headers: { "x-ll-custom-host": profileHost, "x-ll-custom-path": "/" },
      }),
      { db, cacheRedis, now }
    );
    expect(customHtmlRes.status).toBe(200);
    const customHtml = await customHtmlRes.text();
    expect(customHtml).toContain('href="/work"');
    expect(customHtml).toContain('href="/vcf"');
    expect(customHtml).not.toContain(`href="/${seeded.slug}/work"`);

    // Create ungated + gated LINK blocks, shortlink, and QR codes
    const openLink = await seeded.caller.block.create({
      profileId: seeded.profile.id,
      type: "LINK",
      title: "Open Destination",
      url: "https://example.org/open-target",
      data: { v: 1, openInNewTab: true },
    });
    const gatedLink = await seeded.caller.block.create({
      profileId: seeded.profile.id,
      type: "LINK",
      title: "Gated Destination",
      url: "https://example.org/secret-target",
      data: { v: 1, openInNewTab: true },
      gateConfig: { type: "password", password: "topsecretpassword" },
    });

    const shortLink = await seeded.caller.shortlink.create({
      code: `go${uniqueTestId("s").replace(/-/g, "").slice(0, 8)}`,
      title: "Promo Link",
      destinationUrl: "https://example.org/promo",
      domainId: shortDomain.id,
      profileId: seeded.profile.id,
    });

    // Reject self-redirect shortlink loops (/s/* and /q/*)
    await expect(
      seeded.caller.shortlink.create({
        code: `lp${uniqueTestId("l").replace(/-/g, "").slice(0, 8)}`,
        title: "Loop Link",
        destinationUrl: `${env.PUBLIC_URL.replace(/\/$/, "")}/s/${shortLink.code}`,
      })
    ).rejects.toThrow(/shortlink|loop/i);

    // Reject QR contrast < 3.0
    await expect(
      seeded.caller.qr.create({
        name: "Low Contrast QR",
        isDynamic: true,
        targetType: "CUSTOM_URL",
        destinationUrl: "https://example.org/low-contrast",
        design: {
          v: 1,
          fgColor: "#cccccc",
          bgColor: "#ffffff",
          moduleShape: "square",
          eyeFrameShape: "square",
          eyePupilShape: "square",
          frameStyle: "none",
        },
      })
    ).rejects.toThrow(/contrast/i);

    // BLOCK QR targets: ungated redirects directly; gated redirects to bio page (never leaks URL)
    const openBlockQr = await seeded.caller.qr.create({
      name: "Open Block QR",
      isDynamic: true,
      targetType: "BLOCK",
      blockId: openLink.id,
      profileId: seeded.profile.id,
    });
    const gatedBlockQr = await seeded.caller.qr.create({
      name: "Gated Block QR",
      isDynamic: true,
      targetType: "BLOCK",
      blockId: gatedLink.id,
      profileId: seeded.profile.id,
    });
    const shortLinkQr = await seeded.caller.qr.create({
      name: "Shortlink QR",
      isDynamic: true,
      targetType: "SHORTLINK",
      shortLinkId: shortLink.id,
      profileId: seeded.profile.id,
    });

    const humanHeaders = {
      "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
      "x-forwarded-for": "198.51.100.25",
    };
    const botHeaders = {
      "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "x-forwarded-for": "198.51.100.26",
    };

    const openQrRes = await handleDynamicQrRedirect(
      new Request(`http://localhost:3000/q/${openBlockQr.shortCode}`, { headers: humanHeaders }),
      openBlockQr.shortCode!,
      { db, now, cacheRedis }
    );
    expect(openQrRes.status).toBe(302);
    expect(openQrRes.headers.get("location")).toBe("https://example.org/open-target");

    const gatedQrRes = await handleDynamicQrRedirect(
      new Request(`http://localhost:3000/q/${gatedBlockQr.shortCode}`, { headers: humanHeaders }),
      gatedBlockQr.shortCode!,
      { db, now, cacheRedis }
    );
    expect(gatedQrRes.status).toBe(302);
    expect(gatedQrRes.headers.get("location")).toBe(
      `${env.PUBLIC_URL.replace(/\/$/, "")}/${seeded.slug}`
    );

    const shortQrRes = await handleDynamicQrRedirect(
      new Request(`http://localhost:3000/q/${shortLinkQr.shortCode}`, { headers: humanHeaders }),
      shortLinkQr.shortCode!,
      { db, now, cacheRedis }
    );
    expect(shortQrRes.status).toBe(302);
    expect(shortQrRes.headers.get("location")).toContain(`/${shortLink.code}`);

    // Bot UA and 30-min duplicate visitor hits do NOT inflate clickCount or scanCount
    await handleDynamicQrRedirect(
      new Request(`http://localhost:3000/q/${openBlockQr.shortCode}`, { headers: humanHeaders }),
      openBlockQr.shortCode!,
      { db, now, cacheRedis }
    );
    await handleDynamicQrRedirect(
      new Request(`http://localhost:3000/q/${openBlockQr.shortCode}`, { headers: botHeaders }),
      openBlockQr.shortCode!,
      { db, now, cacheRedis }
    );
    const [qrRow] = await db.select().from(qrCodes).where(eq(qrCodes.id, openBlockQr.id));
    expect(qrRow.scanCount).toBe(1);

    await handleShortLinkRedirect(
      new Request(`https://${shortHost}/${shortLink.code}`, { headers: humanHeaders }),
      shortLink.code,
      { domainId: shortDomain.id, db, now, cacheRedis }
    );
    await handleShortLinkRedirect(
      new Request(`https://${shortHost}/${shortLink.code}`, { headers: humanHeaders }),
      shortLink.code,
      { domainId: shortDomain.id, db, now, cacheRedis }
    );
    await handleShortLinkRedirect(
      new Request(`https://${shortHost}/${shortLink.code}`, { headers: botHeaders }),
      shortLink.code,
      { domainId: shortDomain.id, db, now, cacheRedis }
    );
    const [slRow] = await db.select().from(shortLinks).where(eq(shortLinks.id, shortLink.id));
    expect(slRow.clickCount).toBe(1);

    // PRO -> STARTER downgrade deactivates PROFILE custom domain (302) and SHORTLINK custom domain (404)
    await db
      .update(workspaces)
      .set({ plan: "STARTER", profileLimit: 1 })
      .where(eq(workspaces.id, seeded.workspace.id));

    const downgradedProfRes = await handleCustomHostRequest(
      new Request(`https://${profileHost}/`, {
        headers: { "x-ll-custom-host": profileHost, "x-ll-custom-path": "/" },
      }),
      { db, cacheRedis, now }
    );
    expect(downgradedProfRes.status).toBe(302);
    expect(downgradedProfRes.headers.get("location")).toBe(
      `${env.PUBLIC_URL.replace(/\/$/, "")}/${seeded.slug}`
    );
    expect(profileDomain.id).toBeTruthy();

    const downgradedShortRes = await handleCustomHostRequest(
      new Request(`https://${shortHost}/${shortLink.code}`, {
        headers: { "x-ll-custom-host": shortHost, "x-ll-custom-path": `/${shortLink.code}` },
      }),
      { db, cacheRedis, now }
    );
    expect(downgradedShortRes.status).toBe(404);

    // Lite mode masks shortlink.list clickCount and qr.list scanCount as null
    await db
      .update(workspaces)
      .set({ subscriptionStatus: "LITE", accessExpiresAt: new Date(now.getTime() - DAY_MS) })
      .where(eq(workspaces.id, seeded.workspace.id));

    const liteShortlinks = await seeded.caller.shortlink.list();
    const liteQrs = await seeded.caller.qr.list();
    expect(liteShortlinks.isLiteMode).toBe(true);
    expect(liteShortlinks.shortLinks.every((s) => s.clickCount === null)).toBe(true);
    expect(liteQrs.isLiteMode).toBe(true);
    expect(liteQrs.qrCodes.every((q) => q.scanCount === null)).toBe(true);
  });

  it("Test 5: hardens claim reversal cleanup/grants, RFC 4180 CSV/active caps/stale recovery/encrypted Redis DM CSV, atomic IG OAuth state, and IG mirror pruning", async () => {
    const db = getDb();
    const env = getEnv();
    const cacheRedis = getCacheRedis();
    const now = new Date();

    const admin = await seedUserWithWorkspace({ prefix: "p4adm", role: "ADMIN", status: "ACTIVE" });
    const claimant = await seedUserWithWorkspace({
      prefix: "p4clm",
      plan: "PRO",
      status: "PROMO",
      accessExpiresAt: new Date(now.getTime() + 90 * DAY_MS),
    });

    // 5a. Claim reversal: deletes IG connection, prunes ig-mirror uploads, preserves shared uploads & other active promo grants, restores prospectSlug
    const origSlug = uniqueTestId("origp");
    const createdProspect = await createProspectPage({
      adminId: admin.userId,
      slug: origSlug,
      displayName: "Prospect Creator",
      bio: "Original prospect bio",
      grantPlan: "PRO",
      grantDays: 30,
      db,
      now,
    });
    createdProfileIds.push(createdProspect.profileId);

    // Simulate claim into claimant workspace that already holds an unrelated active COUPON grant
    const renamedSlug = uniqueTestId("renp");
    await db.insert(promoGrants).values({
      workspaceId: claimant.workspace.id,
      userId: claimant.userId,
      source: "COUPON",
      plan: "PRO",
      durationDays: 90,
      grantedUntil: new Date(now.getTime() + 90 * DAY_MS),
    });

    const [sharedUpload] = await db
      .insert(uploads)
      .values({
        workspaceId: claimant.workspace.id,
        uploadedByUserId: claimant.userId,
        r2Key: `uploads/${claimant.workspace.id}/shared-avatar.webp`,
        publicUrl: "https://cdn.example.org/shared-avatar.webp",
        mime: "image/webp",
        size: 1024,
        status: "READY",
      })
      .returning();

    await db
      .update(profiles)
      .set({ avatarUploadId: sharedUpload.id })
      .where(eq(profiles.id, claimant.profile.id));

    await db
      .update(profiles)
      .set({
        workspaceId: claimant.workspace.id,
        slug: renamedSlug,
        avatarUploadId: sharedUpload.id,
      })
      .where(eq(profiles.id, createdProspect.profileId));

    await db
      .update(prospectClaims)
      .set({
        status: "CLAIMED",
        claimedByUserId: claimant.userId,
        claimedWorkspaceId: claimant.workspace.id,
        claimedAt: now,
      })
      .where(eq(prospectClaims.id, createdProspect.claimId));

    await db.insert(instagramConnections).values({
      workspaceId: claimant.workspace.id,
      profileId: createdProspect.profileId,
      igUserId: "ig_rev_1",
      igUsername: "rev_creator",
      accessTokenEnc: encryptSecret("ig-token-rev"),
      tokenExpiresAt: new Date(now.getTime() + 30 * DAY_MS),
      autoSyncEnabled: true,
    });

    await db.insert(uploads).values({
      workspaceId: claimant.workspace.id,
      uploadedByUserId: claimant.userId,
      r2Key: `ig-mirror/${claimant.workspace.id}/${createdProspect.profileId}/stale.webp`,
      publicUrl: "https://cdn.example.org/ig-mirror/stale.webp",
      mime: "image/webp",
      size: 512,
      status: "READY",
    });

    const revResult = await reverseProspectClaim({
      claimId: createdProspect.claimId,
      adminId: admin.userId,
      reason: "Wrong recipient verified during audit",
      db,
      now,
    });

    expect(revResult.downgradedWorkspaceToLite).toBe(false);
    expect(revResult.slug).toBe(origSlug);

    const [igAfterRev] = await db
      .select()
      .from(instagramConnections)
      .where(eq(instagramConnections.profileId, createdProspect.profileId));
    expect(igAfterRev).toBeUndefined();

    const [sharedAfterRev] = await db
      .select()
      .from(uploads)
      .where(eq(uploads.id, sharedUpload.id));
    expect(sharedAfterRev.workspaceId).toBe(claimant.workspace.id);

    const [wsAfterRev] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, claimant.workspace.id));
    expect(wsAfterRev.subscriptionStatus).toBe("PROMO");

    // 5b. RFC 4180 mid-field quote parsing, oversized CSV rejection, stale recovery, and encrypted Redis DM CSV
    const parsedRows = parseBulkProspectCsv(
      'slug,display_name,bio\nmy-creator,Jane "The" Creator,Uses 12" vinyl\n'
    );
    expect(parsedRows).toHaveLength(1);
    expect(parsedRows[0].displayName).toBe('Jane "The" Creator');
    expect(parsedRows[0].bio).toBe('Uses 12" vinyl');

    await expect(
      createBulkProspectImportBatch({
        adminId: admin.userId,
        csvText: `slug\n${"a".repeat(env.BULK_PROSPECT_MAX_CSV_BYTES + 100)}`,
        batchTag: "oversized",
        grantPlan: "PRO",
        db,
      })
    ).rejects.toThrow(/maximum size/i);

    const staleDate = new Date(now.getTime() - (env.BULK_PROSPECT_STALE_MINUTES + 10) * 60_000);
    const [staleBatch] = await db
      .insert(prospectImportBatches)
      .values({
        createdByAdminId: admin.userId,
        batchTag: "stale-test",
        grantPlan: "PRO",
        grantDays: 30,
        totalRows: 1,
        status: "PROCESSING",
        updatedAt: staleDate,
        rowsReport: [],
      })
      .returning();
    createdBatchIds.push(staleBatch.id);

    const recoveredCount = await recoverStaleBulkImportBatches(db, now);
    expect(recoveredCount).toBeGreaterThanOrEqual(1);
    const [staleAfter] = await db
      .select()
      .from(prospectImportBatches)
      .where(eq(prospectImportBatches.id, staleBatch.id));
    expect(staleAfter.status).toBe("FAILED");

    const bulkSlug = uniqueTestId("bcsv");
    const createdBatch = await createBulkProspectImportBatch({
      adminId: admin.userId,
      csvText: `slug,display_name,bio\n${bulkSlug},Bulk Creator,Hello world`,
      batchTag: "audit-enc",
      grantPlan: "PRO",
      db,
    });
    createdBatchIds.push(createdBatch.batch.id);
    createdCacheKeys.push(`bulk_prospect_csv:${createdBatch.batch.id}`);

    const processOut = await processBulkProspectImportBatch(
      {
        batchId: createdBatch.batch.id,
        adminId: admin.userId,
        rows: createdBatch.rows,
      },
      { db, cacheRedis, now }
    );
    expect(processOut.createdCount).toBe(1);
    const [bulkProf] = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(eq(profiles.slug, bulkSlug));
    if (bulkProf) createdProfileIds.push(bulkProf.id);

    const rawStoredCsv = await cacheRedis.get(`bulk_prospect_csv:${createdBatch.batch.id}`);
    expect(rawStoredCsv?.startsWith("enc:")).toBe(true);
    const exportedCsv = await getBulkImportExportCsv(createdBatch.batch.id, { cacheRedis });
    expect(exportedCsv.available).toBe(true);
    expect(exportedCsv.csv).toContain(bulkSlug);

    // 5c. Atomic single-use consumeInstagramOAuthState under concurrency
    const { state } = await createInstagramOAuthAuthorizeUrl(
      {
        userId: claimant.userId,
        workspaceId: claimant.workspace.id,
        profileId: claimant.profile.id,
      },
      { cacheRedis }
    );
    const concurrentConsumes = await Promise.all([
      consumeInstagramOAuthState(state, { cacheRedis }),
      consumeInstagramOAuthState(state, { cacheRedis }),
      consumeInstagramOAuthState(state, { cacheRedis }),
    ]);
    const winners = concurrentConsumes.filter((item) => item !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.profileId).toBe(claimant.profile.id);

    // 5d. syncInstagramProfile prunes stale ig-mirror uploads when posts drop off the feed
    const tinyPng = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 100, g: 120, b: 140 } },
    })
      .png()
      .toBuffer();

    const deletedR2Keys: string[] = [];
    const mockStorage: ObjectStorageAdapter = {
      async getObjectBuffer() {
        return tinyPng;
      },
      async putObjectBuffer(key) {
        return `https://cdn.example.org/${key}`;
      },
      async deleteObject(key) {
        deletedR2Keys.push(key);
      },
      getPublicUrl(key) {
        return `https://cdn.example.org/${key}`;
      },
    };

    await db.insert(instagramConnections).values({
      workspaceId: claimant.workspace.id,
      profileId: claimant.profile.id,
      igUserId: "ig_sync_prune",
      igUsername: "sync_prune_creator",
      accessTokenEnc: encryptSecret("ig-sync-token"),
      tokenExpiresAt: new Date(now.getTime() + 30 * DAY_MS),
      autoSyncEnabled: true,
    });

    const staleMirrorKey = `ig-mirror/${claimant.workspace.id}/${claimant.profile.id}/dropped_post.webp`;
    await db.insert(uploads).values({
      workspaceId: claimant.workspace.id,
      uploadedByUserId: claimant.userId,
      r2Key: staleMirrorKey,
      publicUrl: `https://cdn.example.org/${staleMirrorKey}`,
      mime: "image/webp",
      size: 256,
      status: "READY",
    });

    const mockFetcher: typeof fetch = async (inputUrl) => {
      const urlStr = String(inputUrl);
      if (urlStr.includes("/media")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "post_keep_1",
                caption: "Latest release",
                media_type: "IMAGE",
                media_url: "https://cdn.instagram.example.com/keep1.png",
                permalink: "https://www.instagram.com/p/keep1/",
                timestamp: now.toISOString(),
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(new Uint8Array(tinyPng), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    };

    const [prevFlag] = await db
      .select({ enabled: featureFlags.enabled })
      .from(featureFlags)
      .where(eq(featureFlags.key, "instagram_sync_enabled"))
      .limit(1);
    await db
      .insert(featureFlags)
      .values({ key: "instagram_sync_enabled", enabled: true, description: "IG sync test" })
      .onConflictDoUpdate({
        target: featureFlags.key,
        set: { enabled: true },
      });
    await invalidateFeatureFlagCache("instagram_sync_enabled");

    try {
      const syncRes = await syncInstagramProfile(claimant.profile.id, {
        db,
        now,
        storage: mockStorage,
        fetcher: mockFetcher,
      });
      expect(syncRes.skipped).toBe(false);
      expect(syncRes.syncedCount).toBe(1);
      expect(deletedR2Keys).toContain(staleMirrorKey);
    } finally {
      await db
        .update(featureFlags)
        .set({ enabled: prevFlag?.enabled ?? false })
        .where(eq(featureFlags.key, "instagram_sync_enabled"));
      await invalidateFeatureFlagCache("instagram_sync_enabled");
    }

    const [prunedRow] = await db
      .select()
      .from(uploads)
      .where(eq(uploads.r2Key, staleMirrorKey));
    expect(prunedRow).toBeUndefined();
  });
});
