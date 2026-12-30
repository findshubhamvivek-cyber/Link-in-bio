import "dotenv/config";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handlePublicFormSubmit } from "@/app/api/public/forms/[blockId]/submit/route";
import { getEnv, resetEnvCacheForTests } from "@/config/env";
import { closeDb, getDb } from "@/db";
import {
  adminAuditLog,
  blocks,
  espConnections,
  espDeliveryLogs,
  formSubmissions,
  profiles,
  prospectClaims,
  users,
  workspaceMembers,
  workspaces,
} from "@/db/schema";
import { verifyStandardWebhookSignature } from "@/lib/billing/dodo";
import { exportUserAccountData } from "@/lib/compliance/hard-delete";
import {
  createEspConnection,
  deleteEspConnection,
  processEspSyncForSubmission,
  rotateWebhookSigningSecret,
  testEspConnection,
  TransientEspDeliveryError,
  updateEspConnection,
} from "@/lib/esp/service";
import { handlePublicGateUnlock } from "@/lib/gates/unlock";
import { reverseProspectClaim } from "@/lib/growth/claim-reversal";
import { hashOpaqueToken } from "@/lib/growth/prospect-pool";
import type { DnsLookupFn } from "@/lib/growth/importer";
import { runMaintenanceCleanup } from "@/lib/maintenance/cleanup";
import { closeRedis } from "@/lib/redis";
import { createDefaultTheme } from "@/lib/schemas/bio";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { closeQueues } from "@/worker/queues";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

const DAY_MS = 24 * 60 * 60 * 1000;
const TEST_ENC_KEY = "a".repeat(64);
const publicDnsLookup: DnsLookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
const privateDnsLookup: DnsLookupFn = async () => [{ address: "10.0.0.5", family: 4 }];

describe("v1.2 Phase 2: ESP Integrations & Automated Lead Sync", () => {
  const createdUserIds: string[] = [];
  const createdProfileIds: string[] = [];
  const originalEncKey = process.env.TOKEN_ENCRYPTION_KEY;
  const originalAutoDisable = process.env.ESP_AUTO_DISABLE_FAILURE_THRESHOLD;
  const originalMaxConnections = process.env.ESP_MAX_CONNECTIONS_PER_WORKSPACE;

  beforeAll(async () => {
    await ensureSeeded();
    process.env.TOKEN_ENCRYPTION_KEY = TEST_ENC_KEY;
    resetEnvCacheForTests();
  });

  afterAll(async () => {
    if (originalEncKey === undefined) {
      delete process.env.TOKEN_ENCRYPTION_KEY;
    } else {
      process.env.TOKEN_ENCRYPTION_KEY = originalEncKey;
    }
    if (originalAutoDisable === undefined) {
      delete process.env.ESP_AUTO_DISABLE_FAILURE_THRESHOLD;
    } else {
      process.env.ESP_AUTO_DISABLE_FAILURE_THRESHOLD = originalAutoDisable;
    }
    if (originalMaxConnections === undefined) {
      delete process.env.ESP_MAX_CONNECTIONS_PER_WORKSPACE;
    } else {
      process.env.ESP_MAX_CONNECTIONS_PER_WORKSPACE = originalMaxConnections;
    }
    resetEnvCacheForTests();

    const db = getDb();
    for (const pid of createdProfileIds) {
      await db.delete(prospectClaims).where(eq(prospectClaims.profileId, pid));
      await db.delete(profiles).where(eq(profiles.id, pid));
    }
    for (const uid of createdUserIds) {
      await db.delete(adminAuditLog).where(eq(adminAuditLog.adminId, uid));
    }
    await cleanupUsersByIds(createdUserIds);
    await closeQueues();
    await closeRedis();
    await closeDb();
  });

  async function seedWorkspaceUser(options: {
    prefix: string;
    plan?: "STARTER" | "PRO";
    status?: "ACTIVE" | "LITE" | "TRIALING" | "PROMO";
    role?: "USER" | "ADMIN";
    accessExpiresAt?: Date;
  }) {
    const db = getDb();
    const id = uniqueTestId(options.prefix);
    const userId = `u-${id}`;
    const email = `${id}@example.com`;
    const slug = `${id}-bio`;

    await db.insert(users).values({
      id: userId,
      name: `ESP ${options.prefix}`,
      email,
      emailVerified: true,
      role: options.role ?? "USER",
      timezone: "UTC",
    });
    createdUserIds.push(userId);

    const status = options.status ?? "ACTIVE";
    const [workspace] = await db
      .insert(workspaces)
      .values({
        name: `ESP WS ${options.prefix}`,
        ownerId: userId,
        plan: options.plan ?? "STARTER",
        subscriptionStatus: status,
        accessExpiresAt:
          options.accessExpiresAt ??
          (status === "LITE"
            ? new Date(Date.now() - DAY_MS)
            : new Date(Date.now() + 30 * DAY_MS)),
      })
      .returning();

    await db.insert(workspaceMembers).values({
      workspaceId: workspace.id,
      userId,
      role: "OWNER",
    });

    const [profile] = await db
      .insert(profiles)
      .values({
        workspaceId: workspace.id,
        slug,
        displayName: `Creator ${options.prefix}`,
        bio: "ESP test bio",
        theme: createDefaultTheme(),
      })
      .returning();

    return { userId, email, workspace, profile };
  }

  it("enforces encryption preconditions, SSRF/config validation, FOR UPDATE quota cap, RBAC, and secret-free GDPR export", async () => {
    const db = getDb();
    const env = getEnv();
    const owner = await seedWorkspaceUser({ prefix: "esp1" });

    // 1. Missing TOKEN_ENCRYPTION_KEY fails cleanly with PRECONDITION_FAILED
    delete process.env.TOKEN_ENCRYPTION_KEY;
    resetEnvCacheForTests();
    await expect(
      createEspConnection(
        {
          workspaceId: owner.workspace.id,
          provider: "WEBHOOK",
          label: "Blocked No Key",
          config: { targetUrl: "https://hooks.example.org/lead" },
        },
        { db, dnsLookup: publicDnsLookup }
      )
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });

    process.env.TOKEN_ENCRYPTION_KEY = TEST_ENC_KEY;
    process.env.ESP_MAX_CONNECTIONS_PER_WORKSPACE = "3";
    resetEnvCacheForTests();

    // 2. Reject SSRF targets, non-HTTPS, non-443 ports, platform host, private DNS, and bad Mailchimp datacenter
    const badWebhooks = [
      "http://hooks.example.org/lead",
      "https://127.0.0.1/lead",
      "https://169.254.169.254/latest/meta-data",
      "https://hooks.example.org:8443/lead",
      `https://${env.APP_HOST.split(":")[0]}/api/webhooks/loop`,
      "https://user:pass@hooks.example.org/lead",
    ];
    for (const badUrl of badWebhooks) {
      await expect(
        createEspConnection(
          {
            workspaceId: owner.workspace.id,
            provider: "WEBHOOK",
            label: "Bad Webhook",
            config: { targetUrl: badUrl },
          },
          { db, dnsLookup: publicDnsLookup }
        )
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.not.stringMatching(/^\s*\[/),
      });
    }

    // DNS resolving to RFC1918 private IP rejected
    await expect(
      createEspConnection(
        {
          workspaceId: owner.workspace.id,
          provider: "WEBHOOK",
          label: "Private DNS",
          config: { targetUrl: "https://internal.example.org/hook" },
        },
        { db, dnsLookup: privateDnsLookup }
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // Mailchimp datacenter injection rejected
    await expect(
      createEspConnection(
        {
          workspaceId: owner.workspace.id,
          provider: "MAILCHIMP",
          label: "Bad DC",
          secret: "mc-api-key-123456",
          config: { datacenter: "evil.com#", listId: "abc123" },
        },
        { db }
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // 3. Auto-generated whsec_ secret + AES-256-GCM encryption + rotation + GDPR export hygiene
    const createdWebhook = await createEspConnection(
      {
        workspaceId: owner.workspace.id,
        provider: "WEBHOOK",
        label: "Primary Webhook",
        config: { targetUrl: "https://hooks.example.org/leads" },
      },
      { db, dnsLookup: publicDnsLookup }
    );
    expect(createdWebhook.generatedSigningSecret).toMatch(/^whsec_/);
    expect(createdWebhook.connection.secretHint).toMatch(/^••••/);

    const [rawRow] = await db
      .select()
      .from(espConnections)
      .where(eq(espConnections.id, createdWebhook.connection.id))
      .limit(1);
    expect(rawRow.secretEnc.startsWith("v1:")).toBe(true);
    expect(rawRow.secretEnc).not.toContain(createdWebhook.generatedSigningSecret ?? "");

    const rotated = await rotateWebhookSigningSecret(
      {
        workspaceId: owner.workspace.id,
        connectionId: createdWebhook.connection.id,
      },
      { db }
    );
    expect(rotated.signingSecret).toMatch(/^whsec_/);
    expect(rotated.signingSecret).not.toBe(createdWebhook.generatedSigningSecret);

    const exported = await exportUserAccountData(db, owner.userId);
    expect(exported.bundle.espConnections).toHaveLength(1);
    expect(exported.bundle.espConnections[0].label).toBe("Primary Webhook");
    const serializedExport = JSON.stringify(exported.bundle);
    expect(serializedExport).not.toContain("secretEnc");
    expect(serializedExport).not.toContain(rotated.signingSecret);
    expect(serializedExport).not.toContain(rawRow.secretEnc);

    // 4. Concurrent quota enforcement via FOR UPDATE lock (limit = 3, already have 1 -> only 2 more succeed)
    const burstResults = await Promise.allSettled(
      Array.from({ length: 5 }, (_, idx) =>
        createEspConnection(
          {
            workspaceId: owner.workspace.id,
            provider: "KIT",
            label: `Kit Burst ${idx}`,
            secret: `kit_secret_key_${idx}_abcdef`,
            config: { formId: `form_${idx}` },
          },
          { db }
        )
      )
    );
    const fulfilledCount = burstResults.filter((r) => r.status === "fulfilled").length;
    const rejectedCount = burstResults.filter((r) => r.status === "rejected").length;
    expect(fulfilledCount).toBe(2);
    expect(rejectedCount).toBe(3);

    // 5. RBAC: EDITOR member cannot create/delete via tRPC esp router
    const editorId = `u-${uniqueTestId("esped")}`;
    await db.insert(users).values({
      id: editorId,
      name: "ESP Editor",
      email: `${editorId}@example.com`,
      emailVerified: true,
      role: "USER",
      timezone: "UTC",
    });
    createdUserIds.push(editorId);
    await db.insert(workspaceMembers).values({
      workspaceId: owner.workspace.id,
      userId: editorId,
      role: "EDITOR",
    });

    const editorCtx = await createTRPCContext({
      headers: new Headers(),
      userOverride: {
        id: editorId,
        email: `${editorId}@example.com`,
        name: "ESP Editor",
        emailVerified: true,
        role: "USER",
        timezone: "UTC",
        twoFactorEnabled: false,
      },
      workspaceIdOverride: owner.workspace.id,
      dbOverride: db,
    });
    const editorCaller = createCaller(editorCtx);
    const listAsEditor = await editorCaller.esp.list();
    expect(listAsEditor.canManage).toBe(false);
    await expect(
      editorCaller.esp.delete({ connectionId: createdWebhook.connection.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 6. Lite mode still allows deleting connections while blocking mutations
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "LITE",
        accessExpiresAt: new Date(Date.now() - DAY_MS),
      })
      .where(eq(workspaces.id, owner.workspace.id));

    await expect(
      updateEspConnection(
        {
          workspaceId: owner.workspace.id,
          connectionId: createdWebhook.connection.id,
          isEnabled: false,
        },
        { db }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const deleted = await deleteEspConnection(
      { workspaceId: owner.workspace.id, connectionId: createdWebhook.connection.id },
      { db }
    );
    expect(deleted.deleted).toBe(true);
  });

  it("delivers signed webhooks & ESP adapters, blocks 3xx redirects, skips email-less leads, preserves idempotency, retries transient 5xx, and trips circuit breaker on permanent 4xx", async () => {
    const db = getDb();
    process.env.ESP_AUTO_DISABLE_FAILURE_THRESHOLD = "3";
    process.env.ESP_MAX_CONNECTIONS_PER_WORKSPACE = "10";
    resetEnvCacheForTests();

    const owner = await seedWorkspaceUser({ prefix: "esp2" });

    const [formBlock] = await db
      .insert(blocks)
      .values({
        profileId: owner.profile.id,
        type: "FORM",
        title: "Newsletter Signup",
        orderKey: "a0",
        data: {
          v: 1,
          fields: [
            { id: "name", label: "Name", type: "text", required: false },
            { id: "email", label: "Email", type: "email", required: false },
          ],
          submitLabel: "Subscribe",
          successMessage: "Thanks!",
          notifyCreatorEmail: false,
        },
      })
      .returning();

    // Create 4 connections covering all providers
    const webhookConn = await createEspConnection(
      {
        workspaceId: owner.workspace.id,
        provider: "WEBHOOK",
        label: "Signed Webhook",
        config: { targetUrl: "https://hooks.example.org/inbound" },
      },
      { db, dnsLookup: publicDnsLookup }
    );
    const mailchimpConn = await createEspConnection(
      {
        workspaceId: owner.workspace.id,
        provider: "MAILCHIMP",
        label: "Mailchimp Audience",
        secret: "mc_secret_token_9999",
        config: { datacenter: "us21", listId: "aud_1234", doubleOptIn: true, tag: "bio-lead" },
      },
      { db }
    );
    const kitConn = await createEspConnection(
      {
        workspaceId: owner.workspace.id,
        provider: "KIT",
        label: "Kit Subscribers",
        secret: "kit_api_token_8888",
        config: { formId: "frm_42", tagId: "tag_77" },
      },
      { db }
    );
    const beehiivConn = await createEspConnection(
      {
        workspaceId: owner.workspace.id,
        provider: "BEEHIIV",
        label: "Beehiiv Pub",
        secret: "bh_api_token_7777",
        config: { publicationId: "pub_555", sendWelcomeEmail: true, utmSource: "linklease" },
      },
      { db }
    );

    const [submission] = await db
      .insert(formSubmissions)
      .values({
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        blockId: formBlock.id,
        email: "Ada.Lovelace@Example.com",
        answers: { name: "Ada Lovelace", email: "Ada.Lovelace@Example.com" },
        sourceType: "FORM",
        submitterIpHash: "sensitive-ip-hash-must-never-leak",
      })
      .returning();

    const capturedRequests: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      body: string;
    }> = [];

    const mockFetcher: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headersRecord: Record<string, string> = {};
      if (init?.headers && !Array.isArray(init.headers) && !(init.headers instanceof Headers)) {
        for (const [k, v] of Object.entries(init.headers)) {
          if (typeof v === "string") headersRecord[k.toLowerCase()] = v;
        }
      }
      capturedRequests.push({
        url,
        method: init?.method ?? "GET",
        headers: headersRecord,
        body: typeof init?.body === "string" ? init.body : "",
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const fixedNow = new Date();
    const syncRes = await processEspSyncForSubmission(submission.id, {
      db,
      now: fixedNow,
      fetcher: mockFetcher,
      dnsLookup: publicDnsLookup,
    });
    expect(syncRes).toEqual({
      processed: 4,
      delivered: 4,
      skipped: 0,
      failed: 0,
      retryableFailures: 0,
    });

    // Verify Standard Webhooks HMAC signature & PII hygiene
    const webhookReq = capturedRequests.find((r) => r.url === "https://hooks.example.org/inbound");
    expect(webhookReq).toBeDefined();
    expect(webhookReq?.body).not.toContain("sensitive-ip-hash-must-never-leak");
    expect(webhookReq?.body).not.toContain("submitterIpHash");
    expect(
      verifyStandardWebhookSignature({
        rawBody: webhookReq!.body,
        webhookId: webhookReq!.headers["webhook-id"] ?? null,
        webhookTimestamp: webhookReq!.headers["webhook-timestamp"] ?? null,
        webhookSignature: webhookReq!.headers["webhook-signature"] ?? null,
        secret: webhookConn.generatedSigningSecret!,
        now: fixedNow,
      })
    ).toBe(true);

    // Verify Mailchimp PUT MD5 hash + POST /tags
    const expectedMd5 = createHash("md5").update("ada.lovelace@example.com").digest("hex");
    const mcPut = capturedRequests.find(
      (r) =>
        r.method === "PUT" &&
        r.url.includes(`/3.0/lists/aud_1234/members/${expectedMd5}`)
    );
    expect(mcPut).toBeDefined();
    expect(JSON.parse(mcPut!.body)).toMatchObject({
      email_address: "ada.lovelace@example.com",
      status_if_new: "pending",
      merge_fields: { FNAME: "Ada", LNAME: "Lovelace" },
    });
    const mcTag = capturedRequests.find(
      (r) => r.method === "POST" && r.url.endsWith(`/members/${expectedMd5}/tags`)
    );
    expect(mcTag).toBeDefined();

    // Verify Kit subscriber + form + tag calls
    expect(capturedRequests.some((r) => r.url.endsWith("/v4/subscribers"))).toBe(true);
    expect(capturedRequests.some((r) => r.url.endsWith("/v4/forms/frm_42/subscribers"))).toBe(true);
    expect(capturedRequests.some((r) => r.url.endsWith("/v4/tags/tag_77/subscribers"))).toBe(true);

    // Verify Beehiiv publication subscription call
    const bhReq = capturedRequests.find((r) =>
      r.url.endsWith("/v2/publications/pub_555/subscriptions")
    );
    expect(bhReq).toBeDefined();
    expect(bhReq!.headers.authorization).toBe("Bearer bh_api_token_7777");

    // Idempotency: re-running same submission triggers ZERO additional HTTP calls
    const beforeReRun = capturedRequests.length;
    const replayRes = await processEspSyncForSubmission(submission.id, {
      db,
      now: fixedNow,
      fetcher: mockFetcher,
      dnsLookup: publicDnsLookup,
    });
    expect(replayRes.processed).toBe(0);
    expect(capturedRequests.length).toBe(beforeReRun);

    // Test non-destructive testEspConnection for Mailchimp (GET list) & Webhook (POST lead.test)
    const mcTest = await testEspConnection(
      { workspaceId: owner.workspace.id, connectionId: mailchimpConn.connection.id },
      { db, fetcher: mockFetcher, dnsLookup: publicDnsLookup, now: fixedNow }
    );
    expect(mcTest.ok).toBe(true);
    expect(
      capturedRequests.some(
        (r) => r.method === "GET" && r.url.endsWith("/3.0/lists/aud_1234")
      )
    ).toBe(true);

    // Email-less form submission skips email-only ESPs while delivering to Webhook
    const [noEmailSub] = await db
      .insert(formSubmissions)
      .values({
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        blockId: formBlock.id,
        email: null,
        answers: { name: "Anonymous Feedback" },
        sourceType: "FORM",
        submitterIpHash: "test-ip-hash-no-email",
      })
      .returning();

    const noEmailRes = await processEspSyncForSubmission(noEmailSub.id, {
      db,
      now: fixedNow,
      fetcher: mockFetcher,
      dnsLookup: publicDnsLookup,
    });
    expect(noEmailRes).toEqual({
      processed: 4,
      delivered: 1,
      skipped: 3,
      failed: 0,
      retryableFailures: 0,
    });

    // Disable other 3 connections so we isolate Webhook redirect blocking, 503 retry, and 401 circuit breaker
    for (const id of [
      mailchimpConn.connection.id,
      kitConn.connection.id,
      beehiivConn.connection.id,
    ]) {
      await updateEspConnection(
        { workspaceId: owner.workspace.id, connectionId: id, isEnabled: false },
        { db }
      );
    }

    // 302 Redirect blocked permanently (does NOT throw for retry, marks FAILED immediately)
    const [redirectSub] = await db
      .insert(formSubmissions)
      .values({
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        blockId: formBlock.id,
        email: "redir@example.com",
        answers: { email: "redir@example.com" },
        sourceType: "FORM",
        submitterIpHash: "test-ip-hash-redirect",
      })
      .returning();

    const redirectRes = await processEspSyncForSubmission(redirectSub.id, {
      db,
      attempt: 1,
      maxAttempts: 3,
      fetcher: async () =>
        new Response("", {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data" },
        }),
      dnsLookup: publicDnsLookup,
    });
    expect(redirectRes.failed).toBe(1);
    expect(redirectRes.retryableFailures).toBe(0);

    // Transient 503 throws TransientEspDeliveryError before final attempt
    const [transientSub] = await db
      .insert(formSubmissions)
      .values({
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        blockId: formBlock.id,
        email: "retry@example.com",
        answers: { email: "retry@example.com" },
        sourceType: "FORM",
        submitterIpHash: "test-ip-hash-retry",
      })
      .returning();

    await expect(
      processEspSyncForSubmission(transientSub.id, {
        db,
        attempt: 1,
        maxAttempts: 3,
        fetcher: async () => new Response("Service Unavailable", { status: 503 }),
        dnsLookup: publicDnsLookup,
      })
    ).rejects.toBeInstanceOf(TransientEspDeliveryError);

    // Permanent 401 failures trip auto-disable circuit breaker at threshold = 3 (already 1 failure from redirect above)
    for (let i = 0; i < 2; i += 1) {
      const [failSub] = await db
        .insert(formSubmissions)
        .values({
          workspaceId: owner.workspace.id,
          profileId: owner.profile.id,
          blockId: formBlock.id,
          email: `perm${i}@example.com`,
          answers: { email: `perm${i}@example.com` },
          sourceType: "FORM",
          submitterIpHash: `test-ip-hash-perm-${i}`,
        })
        .returning();

      const res = await processEspSyncForSubmission(failSub.id, {
        db,
        attempt: 1,
        maxAttempts: 3,
        fetcher: async () => new Response("Unauthorized", { status: 401 }),
        dnsLookup: publicDnsLookup,
      });
      expect(res.failed).toBe(1);
    }

    const [trippedRow] = await db
      .select()
      .from(espConnections)
      .where(eq(espConnections.id, webhookConn.connection.id))
      .limit(1);
    expect(trippedRow.isEnabled).toBe(false);
    expect(trippedRow.consecutiveFailures).toBe(3);
    expect(trippedRow.lastError).toContain("Auto-paused");

    // Re-enabling resets consecutiveFailures and lastError
    const resumed = await updateEspConnection(
      {
        workspaceId: owner.workspace.id,
        connectionId: webhookConn.connection.id,
        isEnabled: true,
      },
      { db }
    );
    expect(resumed.isEnabled).toBe(true);
    expect(resumed.consecutiveFailures).toBe(0);
    expect(resumed.lastError).toBeNull();

    // Lite mode pauses delivery cleanly (processed: 0, no failures recorded)
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "LITE",
        accessExpiresAt: new Date(Date.now() - DAY_MS),
      })
      .where(eq(workspaces.id, owner.workspace.id));

    const [liteSub] = await db
      .insert(formSubmissions)
      .values({
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        blockId: formBlock.id,
        email: "lite@example.com",
        answers: { email: "lite@example.com" },
        sourceType: "FORM",
        submitterIpHash: "test-ip-hash-lite",
      })
      .returning();

    const liteRes = await processEspSyncForSubmission(liteSub.id, {
      db,
      fetcher: mockFetcher,
      dnsLookup: publicDnsLookup,
    });
    expect(liteRes.processed).toBe(0);
  });

  it("enqueues ESP sync on FORM and LEAD_GATE captures, cleans profile-scoped ESPs on claim reversal, and prunes expired delivery logs", async () => {
    const db = getDb();
    process.env.ESP_MAX_CONNECTIONS_PER_WORKSPACE = "10";
    resetEnvCacheForTests();

    const owner = await seedWorkspaceUser({ prefix: "esp3", status: "PROMO" });
    const admin = await seedWorkspaceUser({ prefix: "esp3adm", role: "ADMIN" });

    // 1. Public FORM & LEAD_GATE capture hooks enqueue ESP sync non-blockingly
    const [formBlock] = await db
      .insert(blocks)
      .values({
        profileId: owner.profile.id,
        type: "FORM",
        title: "Contact Form",
        orderKey: "a0",
        data: {
          v: 1,
          fields: [{ id: "email", label: "Email", type: "email", required: true }],
          submitLabel: "Join",
          successMessage: "Welcome!",
          notifyCreatorEmail: false,
        },
      })
      .returning();

    const [gateBlock] = await db
      .insert(blocks)
      .values({
        profileId: owner.profile.id,
        type: "LINK",
        title: "VIP Guide",
        url: "https://example.com/guide",
        orderKey: "a1",
        data: { v: 1, openInNewTab: true },
        gateConfig: { v: 1, type: "lead", requireName: true, leadPrompt: "Enter email" },
      })
      .returning();

    const enqueuedIds: string[] = [];
    const formResp = await handlePublicFormSubmit(
      new Request("https://linklease.local/api/public/forms/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ answers: { email: "lead-form@example.com" } }),
      }),
      formBlock.id,
      {
        db,
        skipRateLimit: true,
        enqueueEspSync: async (submissionId) => {
          enqueuedIds.push(submissionId);
        },
      }
    );
    expect(formResp.status).toBe(201);
    const formJson = (await formResp.json()) as { submissionId: string };
    expect(enqueuedIds).toContain(formJson.submissionId);

    // Lead gate unlock still succeeds even if enqueueEspSync rejects (non-blocking resilience)
    const gateEnqueued: string[] = [];
    const gateResp = await handlePublicGateUnlock(
      new Request("https://linklease.local/api/public/gates/unlock", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          blockId: gateBlock.id,
          email: "lead-gate@example.com",
          name: "Grace Hopper",
        }),
      }),
      {
        db,
        skipRateLimit: true,
        enqueueEspSync: async (submissionId) => {
          gateEnqueued.push(submissionId);
          throw new Error("Simulated transient Redis outage");
        },
      }
    );
    expect(gateResp.status).toBe(200);
    expect(gateEnqueued).toHaveLength(1);

    // 2. Maintenance cleanup prunes old esp_delivery_logs while keeping recent ones
    const wsWideConn = await createEspConnection(
      {
        workspaceId: owner.workspace.id,
        profileId: null,
        provider: "KIT",
        label: "Workspace-Wide Kit",
        secret: "kit_ws_secret_1234",
        config: {},
      },
      { db }
    );
    const profileScopedConn = await createEspConnection(
      {
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        provider: "BEEHIIV",
        label: "Profile-Scoped Beehiiv",
        secret: "bh_prof_secret_5678",
        config: { publicationId: "pub_scoped_1" },
      },
      { db }
    );

    const now = new Date();
    const expiredDate = new Date(
      now.getTime() - (getEnv().ESP_DELIVERY_LOG_RETENTION_DAYS + 5) * DAY_MS
    );
    const [oldLog] = await db
      .insert(espDeliveryLogs)
      .values({
        workspaceId: owner.workspace.id,
        connectionId: wsWideConn.connection.id,
        submissionId: null,
        status: "DELIVERED",
        attempts: 1,
        httpStatus: 200,
        deliveredAt: expiredDate,
        createdAt: expiredDate,
        updatedAt: expiredDate,
      })
      .returning();
    const [recentLog] = await db
      .insert(espDeliveryLogs)
      .values({
        workspaceId: owner.workspace.id,
        connectionId: wsWideConn.connection.id,
        submissionId: null,
        status: "DELIVERED",
        attempts: 1,
        httpStatus: 200,
        deliveredAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const cleanupRes = await runMaintenanceCleanup({
      db,
      now,
      publicStorage: null,
      privateStorage: null,
    });
    expect(cleanupRes.expiredEspLogsDeleted).toBeGreaterThanOrEqual(1);

    const remainingLogs = await db
      .select({ id: espDeliveryLogs.id })
      .from(espDeliveryLogs)
      .where(eq(espDeliveryLogs.connectionId, wsWideConn.connection.id));
    expect(remainingLogs.map((l) => l.id)).not.toContain(oldLog.id);
    expect(remainingLogs.map((l) => l.id)).toContain(recentLog.id);

    // 3. Claim reversal deletes profile-scoped ESP connection while keeping workspace-wide one
    createdProfileIds.push(owner.profile.id);
    const [claim] = await db
      .insert(prospectClaims)
      .values({
        claimTokenHash: hashOpaqueToken(`ct-${uniqueTestId("esp3")}`),
        previewTokenHash: hashOpaqueToken(`pt-${uniqueTestId("esp3")}`),
        profileId: owner.profile.id,
        prospectSlug: owner.profile.slug,
        batchTag: "esp3-reversal",
        grantPlan: "PRO",
        grantDays: 180,
        createdByAdminId: admin.userId,
        claimedByUserId: owner.userId,
        claimedWorkspaceId: owner.workspace.id,
        status: "CLAIMED",
        expiresAt: new Date(now.getTime() + 30 * DAY_MS),
      })
      .returning();

    await reverseProspectClaim({
      claimId: claim.id,
      adminId: admin.userId,
      reason: "Wrong creator claimed profile — verify ESP cleanup",
      db,
      now,
    });

    const remainingConns = await db
      .select({ id: espConnections.id })
      .from(espConnections)
      .where(eq(espConnections.workspaceId, owner.workspace.id));
    const remainingIds = remainingConns.map((c) => c.id);
    expect(remainingIds).not.toContain(profileScopedConn.connection.id);
    expect(remainingIds).toContain(wsWideConn.connection.id);
  });
});
