import { eq, inArray } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleInstagramOAuthCallback } from "@/app/api/integrations/instagram/callback/route";
import { getEnv } from "@/config/env";
import { closeDb, getDb } from "@/db";
import {
  adminAuditLog,
  blocks,
  customDomains,
  featureFlags,
  instagramConnections,
  linkScans,
  profiles,
  promoGrants,
  prospectClaims,
  prospectImportBatches,
  prospectOptOuts,
  users,
  workspaces,
} from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { exportUserAccountData } from "@/lib/compliance/hard-delete";
import {
  createBulkProspectImportBatch,
  parseBulkProspectCsv,
  processBulkProspectImportBatch,
} from "@/lib/growth/bulk-prospects";
import {
  completeClaimWithCode,
  createProspectPage,
  inspectClaimToken,
  sendClaimVerificationCode,
} from "@/lib/growth/claim-service";
import { hashProspectSlug } from "@/lib/growth/prospect-pool";
import {
  createInstagramOAuthAuthorizeUrl,
  refreshExpiringInstagramTokens,
  syncInstagramProfile,
} from "@/lib/integrations/instagram";
import { closeRedis, getCacheRedis } from "@/lib/redis";
import { renderBioResponseForSlug } from "@/lib/renderer/serve-bio";
import type { ObjectStorageAdapter } from "@/lib/storage/s3";
import { sha256Hex } from "@/lib/trust/crypto";
import { decryptSecret, encryptSecret } from "@/lib/trust/encryption";
import { invalidateFeatureFlagCache } from "@/lib/trust/feature-flags";
import { normalizeUrlForScan } from "@/lib/trust/web-risk";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { closeQueues, getBulkProspectImportQueue } from "@/worker/queues";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

describe("v1.1 Phase 4: Bulk CSV Prospect Seeder, Admin Claim Reversal & Instagram Business Auto-Sync", () => {
  const createdUserIds: string[] = [];
  const createdProfileIds: string[] = [];
  const createdBatchIds: string[] = [];
  const createdOptOutHashes: string[] = [];
  const createdLinkScanHashes: string[] = [];
  const createdCacheKeys: string[] = [];

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    const db = getDb();
    const cacheRedis = getCacheRedis();
    const bulkQueue = getBulkProspectImportQueue();

    for (const batchId of createdBatchIds) {
      await bulkQueue.remove(`bulk-prospect-${batchId}`).catch(() => undefined);
    }
    for (const key of createdCacheKeys) {
      await cacheRedis.del(key);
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
    for (const slugHash of createdOptOutHashes) {
      await db.delete(prospectOptOuts).where(eq(prospectOptOuts.slugHash, slugHash));
    }
    for (const hash of createdLinkScanHashes) {
      await db.delete(linkScans).where(eq(linkScans.urlHash, hash));
    }
    if (createdUserIds.length > 0) {
      // Remove any claims/audit rows created by test admins before deleting admin users (onDelete restrict)
      await db
        .delete(prospectClaims)
        .where(inArray(prospectClaims.createdByAdminId, createdUserIds));
      await db
        .delete(adminAuditLog)
        .where(inArray(adminAuditLog.adminId, createdUserIds));
    }
    await cleanupUsersByIds(createdUserIds);
    await closeQueues();
    await closeRedis();
    await closeDb();
  });

  async function createCallerWithRole(prefix: string, role: "USER" | "ADMIN") {
    const db = getDb();
    const auth = getAuth();
    const email = `${uniqueTestId(prefix)}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: {
        name: role === "ADMIN" ? "Phase 4 Admin" : "Phase 4 Creator",
        email,
        password: "StrongPassword123!",
      },
    });
    createdUserIds.push(signUp.user.id);

    if (role === "ADMIN") {
      await db
        .update(users)
        .set({ role: "ADMIN", twoFactorEnabled: true, emailVerified: true })
        .where(eq(users.id, signUp.user.id));
    } else {
      await db
        .update(users)
        .set({ emailVerified: true })
        .where(eq(users.id, signUp.user.id));
    }

    const ctx = await createTRPCContext({
      headers: new Headers(),
      skipRateLimit: true,
      userOverride: {
        id: signUp.user.id,
        email,
        name: role === "ADMIN" ? "Phase 4 Admin" : "Phase 4 Creator",
        emailVerified: true,
        role,
        timezone: "UTC",
        twoFactorEnabled: role === "ADMIN",
      },
    });
    const caller = createCaller(ctx);
    const ws = await caller.workspace.current();
    return { userId: signUp.user.id, email, caller, workspaceId: ws.workspace.id };
  }

  it("parses bulk CSV prospects, skips opted-out and taken slugs, stores zero raw tokens in Postgres, and serves ephemeral DM-ready CSV with audit logs", async () => {
    const db = getDb();
    const admin = await createCallerWithRole("v11p4adm1", "ADMIN");
    const creator = await createCallerWithRole("v11p4usr1", "USER");

    const takenSlug = uniqueTestId("taken");
    const optedOutSlug = uniqueTestId("optout");
    const validSlug = uniqueTestId("bulkvalid");
    const failedSlug = uniqueTestId("bulkfail");

    // Seed taken profile and opted-out slug
    const takenProfile = await creator.caller.profile.create({
      slug: takenSlug,
      displayName: "Existing Creator",
      bio: "Already claimed",
    });
    createdProfileIds.push(takenProfile.id);

    const optOutHash = hashProspectSlug(optedOutSlug);
    createdOptOutHashes.push(optOutHash);
    await db.insert(prospectOptOuts).values({ slugHash: optOutHash }).onConflictDoNothing();

    // CSV parser rejects missing slug header and enforces row cap
    expect(() => parseBulkProspectCsv("handle,name\nfoo,Bar")).toThrow(/slug/i);
    expect(() =>
      parseBulkProspectCsv("slug\naaa\nbbb\nccc", { maxRows: 2 })
    ).toThrow(/maximum of 2 rows/i);

    const csvText = [
      "slug,source_url,display_name,bio",
      `${validSlug},https://studio.example.org,"Valid, Quoted Studio","Bio with ""quotes"""`,
      `${optedOutSlug},,Opted Out User,Should skip`,
      `${takenSlug},,Taken User,Should skip`,
      `${failedSlug},https://blocked.example.org,Blocked User,Should fail import`,
    ].join("\n");

    const batchTag = uniqueTestId("batch");
    const { batch, rows: parsedRows } = await createBulkProspectImportBatch({
      adminId: admin.userId,
      csvText,
      batchTag,
      grantPlan: "PRO",
      grantDays: 90,
      db,
    });
    createdBatchIds.push(batch.id);
    createdCacheKeys.push(`bulk_prospect_csv:${batch.id}`);
    expect(batch.totalRows).toBe(4);

    // Execute worker processor directly with mocked SSRF importer
    const result = await processBulkProspectImportBatch(
      {
        batchId: batch.id,
        adminId: admin.userId,
        rows: parsedRows,
      },
      {
        db,
        importer: async (url) => {
          if (url.includes("blocked.example.org")) {
            throw new Error("Instagram URLs are not supported");
          }
          return {
            sourceUrl: url,
            sourceType: "website" as const,
            suggestedSlug: validSlug,
            displayName: "Imported Studio",
            bio: "Imported bio",
            links: [{ title: "Portfolio", url: "https://studio.example.org/work" }],
            socials: [],
          };
        },
      }
    );

    expect(result.createdCount).toBe(1);
    expect(result.skippedCount).toBe(2);
    expect(result.failedCount).toBe(1);
    expect(result.csvAvailable).toBe(true);

    // Verify Postgres rows_report NEVER stores raw claim or preview tokens
    const batchDetail = await admin.caller.admin.getBulkImportBatch({ batchId: batch.id });
    expect(batchDetail.batch.status).toBe("COMPLETED");
    const serializedReport = JSON.stringify(batchDetail.batch.rowsReport);
    expect(serializedReport).not.toContain("/claim/");
    expect(serializedReport).not.toContain("/p/");

    const createdRow = batchDetail.batch.rowsReport.find((r) => r.slug === validSlug);
    expect(createdRow?.status).toBe("CREATED");
    if (createdRow?.profileId) createdProfileIds.push(createdRow.profileId);

    // Download temporary DM-ready CSV via admin router -> contains live /p/ and /claim/ URLs
    const exported = await admin.caller.admin.downloadBulkImportCsv({ batchId: batch.id });
    expect(exported.csv).toContain(validSlug);
    expect(exported.csv).toContain("/p/");
    expect(exported.csv).toContain("/claim/");

    // Also verify tRPC startBulkProspectImport queues a batch and logs prospect.bulk_import_started
    const queuedSlug = uniqueTestId("bulkq");
    const queuedBatch = await admin.caller.admin.startBulkProspectImport({
      csvText: `slug,display_name\n${queuedSlug},Queued Creator`,
      batchTag: `${batchTag}-q`,
      grantPlan: "STARTER",
      grantDays: 30,
    });
    createdBatchIds.push(queuedBatch.id);
    createdCacheKeys.push(`bulk_prospect_csv:${queuedBatch.id}`);

    const [startAudit] = await db
      .select({ action: adminAuditLog.action })
      .from(adminAuditLog)
      .where(eq(adminAuditLog.targetId, queuedBatch.id));
    expect(startAudit?.action).toBe("prospect.bulk_import_started");

    const [exportAudit] = await db
      .select({ action: adminAuditLog.action })
      .from(adminAuditLog)
      .where(eq(adminAuditLog.targetId, batch.id));
    expect(exportAudit?.action).toBe("prospect.bulk_import_export_csv");

    // Clean up any profile created if live worker processed queuedBatch asynchronously
    const [maybeQueuedProfile] = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(eq(profiles.slug, queuedSlug))
      .limit(1);
    if (maybeQueuedProfile) createdProfileIds.push(maybeQueuedProfile.id);
  });

  it("atomically reverses a claimed prospect back to the prospect pool, revokes promo grant, detaches custom domains, blocks paid workspace reversal, and issues replacement claim link", async () => {
    const db = getDb();
    const env = getEnv();
    const admin = await createCallerWithRole("v11p4adm2", "ADMIN");
    const claimant = await createCallerWithRole("v11p4clm", "USER");
    const slug = uniqueTestId("revslug");

    const seeded = await createProspectPage({
      adminId: admin.userId,
      slug,
      displayName: "Reversible Creator",
      bio: "Testing claim reversal",
      grantPlan: "PRO",
      grantDays: 180,
      db,
    });
    createdProfileIds.push(seeded.profileId);

    // Claim prospect end-to-end as claimant
    let sentOtp = "";
    await sendClaimVerificationCode({
      rawToken: seeded.claimToken,
      email: claimant.email,
      authenticatedUserId: claimant.userId,
      clientIp: "127.0.0.1",
      skipRateLimit: true,
      db,
      onCodeGenerated: (code) => {
        sentOtp = code;
      },
    });
    expect(sentOtp).toHaveLength(6);

    const claimed = await completeClaimWithCode({
      rawToken: seeded.claimToken,
      email: claimant.email,
      code: sentOtp,
      authenticatedUserId: claimant.userId,
      clientIp: "127.0.0.1",
      skipRateLimit: true,
      db,
    });
    expect(claimed.outcome).toBe("CLAIMED_WITH_PROMO");

    // Attach a custom domain to the claimed profile to verify detachment on reversal
    const customHost = `rev-${slug}.example.org`;
    const [boundDomain] = await db
      .insert(customDomains)
      .values({
        workspaceId: claimant.workspaceId,
        profileId: seeded.profileId,
        hostname: customHost,
        targetType: "PROFILE",
        status: "ACTIVE",
        sslStatus: "active",
        cnameTarget: "origin.example.org",
      })
      .returning();

    // Paid workspace safety check: ACTIVE Dodo subscription blocks accidental reversal
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "ACTIVE",
        dodoSubscriptionId: `sub_${uniqueTestId("dodo")}`,
      })
      .where(eq(workspaces.id, claimant.workspaceId));

    await expect(
      admin.caller.admin.reverseClaim({
        claimId: seeded.claimId,
        reason: "Testing paid safeguard block",
        overridePaidCheck: false,
      })
    ).rejects.toThrow(/paid Dodo subscription/i);

    // Restore to unpaid PROMO state and perform reversal with replacement link
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "PROMO",
        dodoSubscriptionId: null,
      })
      .where(eq(workspaces.id, claimant.workspaceId));

    const reversed = await admin.caller.admin.reverseClaim({
      claimId: seeded.claimId,
      reason: "Wrong recipient accidentally claimed creator handle",
      overridePaidCheck: false,
      issueReplacementLink: true,
    });

    expect(reversed.revokedPromoGrant).toBe(true);
    expect(reversed.downgradedWorkspaceToLite).toBe(true);
    expect(reversed.detachedDomainsCount).toBe(1);
    expect(reversed.replacement?.claimUrl).toContain("/claim/");

    // Verify profile returned to prospect pool with isNoindex = true
    const [movedProfile] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, seeded.profileId));
    expect(movedProfile?.workspaceId).not.toBe(claimant.workspaceId);
    expect(movedProfile?.isNoindex).toBe(true);

    // Verify promo grant deleted & claimant workspace reverted to STARTER / LITE
    const remainingGrants = await db
      .select()
      .from(promoGrants)
      .where(eq(promoGrants.workspaceId, claimant.workspaceId));
    expect(remainingGrants).toHaveLength(0);

    const [updatedWs] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, claimant.workspaceId));
    expect(updatedWs?.subscriptionStatus).toBe("LITE");
    expect(updatedWs?.plan).toBe("STARTER");
    expect(updatedWs?.profileLimit).toBe(env.DEFAULT_STARTER_PROFILE_LIMIT);

    // Verify custom domain was detached
    const [detachedDomain] = await db
      .select()
      .from(customDomains)
      .where(eq(customDomains.id, boundDomain.id));
    expect(detachedDomain?.profileId).toBeNull();

    // Original claim token dead-ends; replacement claim token is LIVE
    const oldInspect = await inspectClaimToken(seeded.claimToken, { db });
    expect(oldInspect.state).toBe("DEAD_END");

    const replacementToken = reversed.replacement!.claimUrl.split("/claim/")[1];
    const newInspect = await inspectClaimToken(replacementToken, { db });
    expect(newInspect.state).toBe("LIVE");

    // Audit log recorded the reversal
    const auditRows = await db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.targetId, seeded.claimId));
    expect(auditRows.some((a) => a.action === "prospect.reverse_claim")).toBe(true);
  });

  it("encrypts tokens with AES-256-GCM, validates Instagram OAuth CSRF state, mirrors thumbnails to WebP R2, filters unsafe caption URLs, renders INSTAGRAM HTML, and refreshes expiring tokens", async () => {
    const db = getDb();
    const env = getEnv();
    const creator = await createCallerWithRole("v11p4ig", "USER");
    const slug = uniqueTestId("igcreator");
    const profile = await creator.caller.profile.create({
      slug,
      displayName: "IG AutoSync Creator",
      bio: "Testing Instagram Business auto-sync",
    });

    // 1. AES-256-GCM round-trip & tamper detection
    const enc1 = encryptSecret("ig-long-lived-secret-token");
    const enc2 = encryptSecret("ig-long-lived-secret-token");
    expect(enc1.startsWith("v1:")).toBe(true);
    expect(enc1).not.toBe(enc2); // random 96-bit IV each call
    expect(decryptSecret(enc1)).toBe("ig-long-lived-secret-token");

    const tampered = `${enc1.slice(0, -2)}${enc1.endsWith("00") ? "ff" : "00"}`;
    expect(() => decryptSecret(tampered)).toThrow();

    // Save existing feature flags to restore cleanly in finally
    const [prevIgFlag] = await db
      .select()
      .from(featureFlags)
      .where(eq(featureFlags.key, "instagram_sync_enabled"))
      .limit(1);
    const [prevWebRiskFlag] = await db
      .select()
      .from(featureFlags)
      .where(eq(featureFlags.key, "web_risk_enforce_block"))
      .limit(1);

    const safeCaptionUrl = "https://shop.example.org/drop-1";
    const unsafeCaptionUrl = `https://phish-${slug}.invalid/steal`;
    const unsafeNormalized = normalizeUrlForScan(unsafeCaptionUrl);
    const unsafeHash = sha256Hex(unsafeNormalized);
    createdLinkScanHashes.push(unsafeHash);

    const prevAppId = process.env.META_APP_ID;
    const prevAppSecret = process.env.META_APP_SECRET;

    // Create a valid 16x16 PNG buffer via Sharp for mocked Instagram media download
    const samplePngBuffer = await sharp({
      create: {
        width: 16,
        height: 16,
        channels: 3,
        background: { r: 224, g: 90, b: 71 },
      },
    })
      .png()
      .toBuffer();

    const storedObjects = new Map<string, { body: Buffer; contentType: string }>();
    const memoryStorage: ObjectStorageAdapter = {
      async getObjectBuffer(key) {
        const entry = storedObjects.get(key);
        if (!entry) throw new Error("Not found");
        return entry.body;
      },
      async putObjectBuffer(key, body, contentType) {
        storedObjects.set(key, { body, contentType });
        return `https://cdn.example.org/${key}`;
      },
      async deleteObject(key) {
        storedObjects.delete(key);
      },
      getPublicUrl(key) {
        return `https://cdn.example.org/${key}`;
      },
    };

    try {
      await db
        .insert(featureFlags)
        .values({ key: "instagram_sync_enabled", enabled: true })
        .onConflictDoUpdate({ target: featureFlags.key, set: { enabled: true } });
      await db
        .insert(featureFlags)
        .values({ key: "web_risk_enforce_block", enabled: true })
        .onConflictDoUpdate({ target: featureFlags.key, set: { enabled: true } });
      await invalidateFeatureFlagCache("instagram_sync_enabled");
      await invalidateFeatureFlagCache("web_risk_enforce_block");

      await db
        .insert(linkScans)
        .values({
          urlHash: unsafeHash,
          normalizedUrl: unsafeNormalized,
          verdict: "SOCIAL_ENGINEERING",
          threatTypes: ["SOCIAL_ENGINEERING"],
          scannedAt: new Date(),
          expiresAt: new Date(Date.now() + 3600 * 1000),
        })
        .onConflictDoUpdate({
          target: linkScans.urlHash,
          set: { verdict: "SOCIAL_ENGINEERING", expiresAt: new Date(Date.now() + 3600 * 1000) },
        });

      // 2. OAuth CSRF state validation & callback flow
      // Test forged state rejection
      const badStateRes = await handleInstagramOAuthCallback(
        new Request(
          `${env.APP_URL}/api/integrations/instagram/callback?code=abc&state=deadbeefdeadbeefdeadbeefdeadbeef`
        ),
        { db, sessionUserId: creator.userId, storage: memoryStorage }
      );
      expect(badStateRes.status).toBe(302);
      expect(badStateRes.headers.get("Location")).toContain("ig_error=invalid_state");

      // Inject temporary Meta credentials into env cache for callback exchange
      const { resetEnvCacheForTests } = await import("@/config/env");
      process.env.META_APP_ID = "meta-test-app-id";
      process.env.META_APP_SECRET = "meta-test-app-secret";
      resetEnvCacheForTests();

      const { state } = await createInstagramOAuthAuthorizeUrl({
        userId: creator.userId,
        workspaceId: creator.workspaceId,
        profileId: profile.id,
      });

      const mockFetcher = (async (urlInput: string | URL) => {
        const u = String(urlInput);
        if (u.includes("/oauth/access_token")) {
          return new Response(JSON.stringify({ access_token: "short-token-1", user_id: "178414001" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (u.includes("grant_type=ig_exchange_token")) {
          return new Response(
            JSON.stringify({ access_token: "long-token-initial", expires_in: 5 * 86400 }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (u.includes("/me?")) {
          return new Response(JSON.stringify({ id: "178414001", username: "studio_ig" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (u.includes("/media?")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "ig_post_1",
                  caption: `New ceramics drop live at ${safeCaptionUrl}!`,
                  media_type: "IMAGE",
                  media_url: "https://scontent.cdninstagram.invalid/p1.png",
                  permalink: "https://instagram.com/p/post1",
                },
                {
                  id: "ig_post_2",
                  caption: `Suspicious link ${unsafeCaptionUrl}`,
                  media_type: "IMAGE",
                  media_url: "https://scontent.cdninstagram.invalid/p2.png",
                  permalink: "https://instagram.com/p/post2",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (u.includes("scontent.cdninstagram.invalid")) {
          return new Response(new Uint8Array(samplePngBuffer), {
            status: 200,
            headers: { "Content-Type": "image/png" },
          });
        }
        if (u.includes("grant_type=ig_refresh_token")) {
          return new Response(
            JSON.stringify({ access_token: "long-token-refreshed", expires_in: 60 * 86400 }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      const callbackRes = await handleInstagramOAuthCallback(
        new Request(
          `${env.APP_URL}/api/integrations/instagram/callback?code=oauth-code-1&state=${state}`
        ),
        {
          db,
          sessionUserId: creator.userId,
          fetcher: mockFetcher,
          storage: memoryStorage,
        }
      );
      expect(callbackRes.status).toBe(302);
      expect(callbackRes.headers.get("Location")).toContain("ig=connected");

      // Verify encrypted token stored (never plaintext)
      const [conn] = await db
        .select()
        .from(instagramConnections)
        .where(eq(instagramConnections.profileId, profile.id));
      expect(conn).toBeTruthy();
      expect(conn.igUsername).toBe("studio_ig");
      expect(conn.accessTokenEnc.startsWith("v1:")).toBe(true);
      expect(conn.accessTokenEnc).not.toContain("long-token-initial");
      expect(decryptSecret(conn.accessTokenEnc)).toBe("long-token-initial");

      // Verify WebP thumbnails were mirrored to R2
      expect(storedObjects.size).toBe(2);
      for (const [key, obj] of storedObjects.entries()) {
        expect(key).toMatch(/^ig-mirror\/.*\.webp$/);
        expect(obj.contentType).toBe("image/webp");
        expect(obj.body.subarray(0, 4).toString("ascii")).toBe("RIFF"); // WebP container header
      }

      // Verify INSTAGRAM block data: safe caption URL extracted, unsafe Web Risk URL stripped
      const [igBlock] = await db
        .select()
        .from(blocks)
        .where(eq(blocks.id, conn.syncBlockId!));
      const igData = igBlock.data as {
        items: Array<{ id: string; mediaUrl: string; extractedUrl?: string; permalink: string }>;
      };
      expect(igData.items).toHaveLength(2);
      expect(igData.items[0].mediaUrl).toContain("https://cdn.example.org/ig-mirror/");
      expect(igData.items[0].extractedUrl).toBe(safeCaptionUrl);
      expect(igData.items[1].extractedUrl).toBeUndefined();

      // Verify plain-HTML public bio page renders INSTAGRAM grid cleanly under budget
      const htmlRes = await renderBioResponseForSlug(slug, { db });
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain("https://cdn.example.org/ig-mirror/");
      expect(html).toContain(safeCaptionUrl);
      expect(html).not.toContain(unsafeCaptionUrl);
      expect(Buffer.byteLength(html, "utf8")).toBeLessThan(30_720);

      // 3. Proactive token refresh before expiry (5 days < 14 day threshold)
      const refreshSummary = await refreshExpiringInstagramTokens({
        db,
        fetcher: mockFetcher,
      });
      expect(refreshSummary.refreshed).toBeGreaterThanOrEqual(1);
      const [refreshedConn] = await db
        .select()
        .from(instagramConnections)
        .where(eq(instagramConnections.id, conn.id));
      expect(decryptSecret(refreshedConn.accessTokenEnc)).toBe("long-token-refreshed");

      // 4. Lite mode pauses Instagram sync cleanly while preserving synced items
      await db
        .update(workspaces)
        .set({
          subscriptionStatus: "LITE",
          accessExpiresAt: new Date(Date.now() - 3600 * 1000),
        })
        .where(eq(workspaces.id, creator.workspaceId));

      const liteSync = await syncInstagramProfile(profile.id, {
        db,
        fetcher: mockFetcher,
        storage: memoryStorage,
      });
      expect(liteSync.skipped).toBe(true);
      expect(liteSync.reason).toBe("lite_mode");

      // 5. GDPR export includes safe Instagram metadata without leaking encrypted/raw tokens
      const exported = await exportUserAccountData(db, creator.userId);
      expect(exported.bundle.instagramConnections).toHaveLength(1);
      expect(exported.bundle.instagramConnections[0].igUsername).toBe("studio_ig");
      expect(JSON.stringify(exported.bundle)).not.toContain("long-token-refreshed");
    } finally {
      const { resetEnvCacheForTests } = await import("@/config/env");
      if (prevAppId === undefined) delete process.env.META_APP_ID;
      else process.env.META_APP_ID = prevAppId;
      if (prevAppSecret === undefined) delete process.env.META_APP_SECRET;
      else process.env.META_APP_SECRET = prevAppSecret;
      resetEnvCacheForTests();

      await db
        .insert(featureFlags)
        .values({ key: "instagram_sync_enabled", enabled: prevIgFlag?.enabled ?? false })
        .onConflictDoUpdate({
          target: featureFlags.key,
          set: { enabled: prevIgFlag?.enabled ?? false },
        });
      await db
        .insert(featureFlags)
        .values({ key: "web_risk_enforce_block", enabled: prevWebRiskFlag?.enabled ?? true })
        .onConflictDoUpdate({
          target: featureFlags.key,
          set: { enabled: prevWebRiskFlag?.enabled ?? true },
        });
      await invalidateFeatureFlagCache("instagram_sync_enabled");
      await invalidateFeatureFlagCache("web_risk_enforce_block");
    }
  });
});
