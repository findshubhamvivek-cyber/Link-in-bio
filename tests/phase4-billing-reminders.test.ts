import "dotenv/config";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as emailUnsubscribePost } from "@/app/api/email/unsubscribe/route";
import { POST as dodoWebhookPost } from "@/app/api/webhooks/dodo/route";
import { POST as resendWebhookPost } from "@/app/api/webhooks/resend/route";
import { resetEnvCacheForTests } from "@/config/env";
import { getDb } from "@/db";
import {
  billingWebhookEvents,
  profiles,
  subscriptionNotifications,
  users,
  workspaceMembers,
  workspaces,
} from "@/db/schema";
import { signStandardWebhookPayload } from "@/lib/billing/dodo";
import {
  isWithinUserSendWindow,
  runEntitlementLifecycle,
  selectLatestCrossedMilestone,
  sweepPendingNotifications,
} from "@/lib/billing/lifecycle";
import { computeBillingEligibility } from "@/lib/billing/plans";
import { createUnsubscribeToken } from "@/lib/billing/reminders";
import { setDodoSubscriptionFetcherForTests } from "@/lib/billing/webhooks";
import { getQueueRedis } from "@/lib/redis";
import { createDefaultTheme } from "@/lib/schemas/bio";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("Phase 4: Dodo billing, webhooks, entitlement lifecycle & reminder outbox", () => {
  const createdUserIds: string[] = [];
  const createdWebhookIds: string[] = [];
  const originalDodoSecret = process.env.DODO_WEBHOOK_SECRET;
  const originalResendSecret = process.env.RESEND_WEBHOOK_SECRET;
  const testDodoSecret = "whsec_dGVzdF9kb2RvX3NlY3JldF9rZXlfMTIzNDU2";
  const testResendSecret = "whsec_dGVzdF9yZXNlbmRfc2VjcmV0X2tleV8xMjM0NTY=";

  async function seedCreatorWorkspace(options: {
    status: "TRIALING" | "PROMO" | "ACTIVE" | "ON_HOLD" | "LITE";
    accessExpiresAt: Date;
    graceEndsAt?: Date | null;
    dodoSubscriptionId?: string | null;
    timezone?: string;
  }) {
    const db = getDb();
    const id = uniqueTestId("p4b");
    const userId = `u-${id}`;
    const email = `${id}@example.com`;
    const slug = `${id}-page`;

    await db.insert(users).values({
      id: userId,
      name: "Phase 4 Creator",
      email,
      emailVerified: true,
      timezone: options.timezone ?? "Asia/Kolkata",
    });
    createdUserIds.push(userId);

    const [ws] = await db
      .insert(workspaces)
      .values({
        name: "Creator Studio",
        ownerId: userId,
        plan: "PRO",
        subscriptionStatus: options.status,
        accessExpiresAt: options.accessExpiresAt,
        graceEndsAt: options.graceEndsAt ?? null,
        dodoSubscriptionId: options.dodoSubscriptionId ?? null,
        profileLimit: 5,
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
        displayName: "Phase 4 Creator",
        bio: "Testing billing lifecycle",
        theme: createDefaultTheme(),
        isNoindex: false,
      })
      .returning();

    return { userId, email, workspace: ws, profile };
  }

  beforeAll(async () => {
    await ensureSeeded();
    process.env.DODO_WEBHOOK_SECRET = testDodoSecret;
    process.env.RESEND_WEBHOOK_SECRET = testResendSecret;
    resetEnvCacheForTests();
  });

  afterAll(async () => {
    setDodoSubscriptionFetcherForTests(null);
    const db = getDb();
    if (createdWebhookIds.length > 0) {
      await db
        .delete(billingWebhookEvents)
        .where(inArray(billingWebhookEvents.webhookId, createdWebhookIds));
    }
    await cleanupUsersByIds(createdUserIds);
    process.env.DODO_WEBHOOK_SECRET = originalDodoSecret;
    process.env.RESEND_WEBHOOK_SECRET = originalResendSecret;
    resetEnvCacheForTests();
  });

  it("enforces pay-early windows (trial <= 30d), verifies Standard Webhooks, deduplicates events, and handles reactivation, on_hold grace, and disputes", async () => {
    const now = new Date("2026-12-23T12:00:00Z");

    // 1. Pay-early window checks
    const farPromo = computeBillingEligibility(
      {
        subscriptionStatus: "PROMO",
        accessExpiresAt: new Date(now.getTime() + 90 * DAY_MS),
        graceEndsAt: null,
      },
      now
    );
    expect(farPromo.canCheckout).toBe(false);
    expect(farPromo.reason).toBe("OUTSIDE_PAY_EARLY_WINDOW");
    expect(farPromo.payEarlyOpensAt).not.toBeNull();

    const nearPromo = computeBillingEligibility(
      {
        subscriptionStatus: "PROMO",
        accessExpiresAt: new Date(now.getTime() + 20 * DAY_MS),
        graceEndsAt: null,
      },
      now
    );
    expect(nearPromo.canCheckout).toBe(true);
    expect(nearPromo.trialPeriodDays).toBe(20);
    expect(nearPromo.trialPeriodDays).toBeLessThanOrEqual(30);

    const liteEligibility = computeBillingEligibility(
      {
        subscriptionStatus: "LITE",
        accessExpiresAt: new Date(now.getTime() - 2 * DAY_MS),
        graceEndsAt: null,
      },
      now
    );
    expect(liteEligibility.canCheckout).toBe(true);
    expect(liteEligibility.trialPeriodDays).toBe(0);

    // 2. Seed a LITE workspace to verify HTTP webhook boundary
    const seeded = await seedCreatorWorkspace({
      status: "LITE",
      accessExpiresAt: new Date(now.getTime() - 5 * DAY_MS),
    });

    const subId = `sub_${uniqueTestId("dodo")}`;
    const custId = `cus_${uniqueTestId("dodo")}`;
    const nextBilling = new Date(Date.now() + 30 * DAY_MS);

    setDodoSubscriptionFetcherForTests(async (id) => ({
      subscriptionId: id,
      customerId: custId,
      productId: null,
      status: "active",
      nextBillingDate: nextBilling,
      expiresAt: nextBilling,
      cancelledAt: null,
      currency: "INR",
      metadata: {
        workspace_id: seeded.workspace.id,
        plan: "PRO",
        interval: "MONTHLY",
        currency: "INR",
      },
    }));

    const activeBody = JSON.stringify({
      type: "subscription.active",
      data: {
        subscription_id: subId,
        customer_id: custId,
        metadata: { workspace_id: seeded.workspace.id },
      },
    });
    const ts = String(Math.floor(Date.now() / 1000));

    // Reject forged signature
    const badRes = await dodoWebhookPost(
      new Request("http://localhost:3000/api/webhooks/dodo", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "webhook-id": uniqueTestId("wh-bad"),
          "webhook-timestamp": ts,
          "webhook-signature": "v1,invalidSignatureBase64==",
        },
        body: activeBody,
      })
    );
    expect(badRes.status).toBe(401);

    // Accept valid Standard Webhooks signature and reactivate LITE -> ACTIVE
    const activeWhId = uniqueTestId("wh-act");
    createdWebhookIds.push(activeWhId);
    const activeSig = signStandardWebhookPayload({
      webhookId: activeWhId,
      webhookTimestamp: ts,
      rawBody: activeBody,
      secret: testDodoSecret,
    });

    const okRes = await dodoWebhookPost(
      new Request("http://localhost:3000/api/webhooks/dodo", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "webhook-id": activeWhId,
          "webhook-timestamp": ts,
          "webhook-signature": activeSig,
        },
        body: activeBody,
      })
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { duplicate: boolean; handled: boolean };
    expect(okJson.duplicate).toBe(false);
    expect(okJson.handled).toBe(true);

    const db = getDb();
    const [reactivated] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, seeded.workspace.id));
    expect(reactivated.subscriptionStatus).toBe("ACTIVE");
    expect(reactivated.dodoSubscriptionId).toBe(subId);
    expect(reactivated.billingCurrency).toBe("INR");

    // Verify profile cache tag was marked dirty on LITE -> ACTIVE reactivation
    const dirtyTags = await getQueueRedis().smembers("cf:dirty_tags");
    expect(dirtyTags).toContain(`p-${seeded.profile.id}`);

    // Duplicate webhook-id is safely deduplicated
    const dupRes = await dodoWebhookPost(
      new Request("http://localhost:3000/api/webhooks/dodo", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "webhook-id": activeWhId,
          "webhook-timestamp": ts,
          "webhook-signature": activeSig,
        },
        body: activeBody,
      })
    );
    expect(dupRes.status).toBe(200);
    const dupJson = (await dupRes.json()) as { duplicate: boolean };
    expect(dupJson.duplicate).toBe(true);

    // Order-independent on_hold -> sets 3-day grace window
    setDodoSubscriptionFetcherForTests(async (id) => ({
      subscriptionId: id,
      customerId: custId,
      productId: null,
      status: "on_hold",
      nextBillingDate: null,
      expiresAt: null,
      cancelledAt: null,
      currency: "INR",
      metadata: { workspace_id: seeded.workspace.id },
    }));

    const holdWhId = uniqueTestId("wh-hold");
    createdWebhookIds.push(holdWhId);
    const holdBody = JSON.stringify({
      type: "subscription.on_hold",
      data: { subscription_id: subId },
    });
    const holdRes = await dodoWebhookPost(
      new Request("http://localhost:3000/api/webhooks/dodo", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "webhook-id": holdWhId,
          "webhook-timestamp": ts,
          "webhook-signature": signStandardWebhookPayload({
            webhookId: holdWhId,
            webhookTimestamp: ts,
            rawBody: holdBody,
            secret: testDodoSecret,
          }),
        },
        body: holdBody,
      })
    );
    expect(holdRes.status).toBe(200);
    const [onHoldWs] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, seeded.workspace.id));
    expect(onHoldWs.subscriptionStatus).toBe("ON_HOLD");
    expect(onHoldWs.graceEndsAt).not.toBeNull();

    // Dispute immediately downgrades workspace to LITE and records disputeFlaggedAt
    const disputeWhId = uniqueTestId("wh-disp");
    createdWebhookIds.push(disputeWhId);
    const disputeBody = JSON.stringify({
      type: "dispute.opened",
      data: { subscription_id: subId },
    });
    const disputeRes = await dodoWebhookPost(
      new Request("http://localhost:3000/api/webhooks/dodo", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "webhook-id": disputeWhId,
          "webhook-timestamp": ts,
          "webhook-signature": signStandardWebhookPayload({
            webhookId: disputeWhId,
            webhookTimestamp: ts,
            rawBody: disputeBody,
            secret: testDodoSecret,
          }),
        },
        body: disputeBody,
      })
    );
    expect(disputeRes.status).toBe(200);
    const [disputedWs] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, seeded.workspace.id));
    expect(disputedWs.subscriptionStatus).toBe("LITE");
    expect(disputedWs.disputeFlaggedAt).not.toBeNull();
  });

  it("protects paying subscribers with live Dodo check, applies latest-milestone-only outbox + retries, and enforces bounce/unsubscribe suppression", async () => {
    const db = getDb();
    // 04:30 UTC === 10:00 AM IST (Asia/Kolkata)
    const istTenAm = new Date("2026-12-23T04:30:00Z");
    expect(isWithinUserSendWindow("Asia/Kolkata", istTenAm, 10)).toBe(true);
    expect(isWithinUserSendWindow("UTC", istTenAm, 10)).toBe(false);

    // Latest-milestone-only rule skips older missed milestones
    const latestPromo = selectLatestCrossedMilestone(
      {
        subscriptionStatus: "PROMO",
        billingInterval: null,
        accessExpiresAt: new Date(istTenAm.getTime() + 2 * DAY_MS),
        graceEndsAt: null,
      },
      istTenAm
    );
    expect(latestPromo?.milestone).toBe("PROMO_T3");

    // 1. Late-webhook protection: expired ACTIVE workspace with active Dodo sub stays FULL
    const paidSubId = `sub_live_${uniqueTestId("ok")}`;
    const paid = await seedCreatorWorkspace({
      status: "ACTIVE",
      accessExpiresAt: new Date(istTenAm.getTime() - 2 * 60 * 60 * 1000),
      dodoSubscriptionId: paidSubId,
    });

    // 2. Expired TRIALING workspace with no Dodo sub drops to LITE and sends LITE_T0 once
    const lapsed = await seedCreatorWorkspace({
      status: "TRIALING",
      accessExpiresAt: new Date(istTenAm.getTime() - 60 * 60 * 1000),
    });

    // 3. LITE workspace at T+8d tests win-back RFC 8058 unsubscribe + retry sweeper
    const winback = await seedCreatorWorkspace({
      status: "LITE",
      accessExpiresAt: new Date(istTenAm.getTime() - 8 * DAY_MS),
      timezone: "Asia/Kolkata",
    });

    const delivered: Array<{ to: string; idempotencyKey?: string; headers?: Record<string, string> }> = [];
    const failOnEmail = winback.email;

    const run1 = await runEntitlementLifecycle({
      db,
      now: istTenAm,
      fetchSubscription: async (id) => ({
        subscriptionId: id,
        customerId: "cus_live",
        productId: null,
        status: "active",
        nextBillingDate: new Date(istTenAm.getTime() + 30 * DAY_MS),
        expiresAt: new Date(istTenAm.getTime() + 30 * DAY_MS),
        cancelledAt: null,
        currency: "USD",
        metadata: { workspace_id: paid.workspace.id },
      }),
      sendEmailFn: async (input) => {
        if (input.to === failOnEmail) {
          throw new Error("Simulated transient SMTP timeout");
        }
        delivered.push({
          to: input.to,
          idempotencyKey: input.idempotencyKey,
          headers: input.headers,
        });
        return { sent: true, providerMessageId: `msg_${uniqueTestId("ok")}` };
      },
    });

    expect(run1.preventedByLiveDodoCheck).toBeGreaterThanOrEqual(1);
    expect(run1.transitionedToLite).toBeGreaterThanOrEqual(1);

    const [paidAfter] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, paid.workspace.id));
    expect(paidAfter.subscriptionStatus).toBe("ACTIVE");
    expect(paidAfter.accessExpiresAt.getTime()).toBeGreaterThan(istTenAm.getTime());

    const [lapsedAfter] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, lapsed.workspace.id));
    expect(lapsedAfter.subscriptionStatus).toBe("LITE");
    expect(delivered.filter((d) => d.to === lapsed.email)).toHaveLength(1);

    // Re-running lifecycle in the same cycle must NOT send a duplicate email (UNIQUE outbox)
    await runEntitlementLifecycle({
      db,
      now: istTenAm,
      sendEmailFn: async (input) => {
        delivered.push({ to: input.to, idempotencyKey: input.idempotencyKey });
        return { sent: true, providerMessageId: "dup" };
      },
    });
    expect(delivered.filter((d) => d.to === lapsed.email)).toHaveLength(1);

    // Retry sweeper retries PENDING row until REMINDER_MAX_ATTEMPTS (5), then marks FAILED
    const [pendingRow] = await db
      .select()
      .from(subscriptionNotifications)
      .where(eq(subscriptionNotifications.workspaceId, winback.workspace.id));
    expect(pendingRow.status).toBe("PENDING");
    expect(pendingRow.attempts).toBe(1);

    let sweepTime = new Date(istTenAm.getTime() + 20 * 60 * 1000);
    for (let attempt = 2; attempt <= 5; attempt++) {
      await sweepPendingNotifications({
        db,
        now: sweepTime,
        sendEmailFn: async () => {
          throw new Error("Still failing");
        },
      });
      sweepTime = new Date(sweepTime.getTime() + 20 * 60 * 1000);
    }

    const [failedRow] = await db
      .select()
      .from(subscriptionNotifications)
      .where(eq(subscriptionNotifications.id, pendingRow.id));
    expect(failedRow.status).toBe("FAILED");
    expect(failedRow.attempts).toBe(5);

    // RFC 8058 one-click unsubscribe sets marketingUnsubscribedAt
    const unsubToken = createUnsubscribeToken(winback.userId);
    const unsubRes = await emailUnsubscribePost(
      new Request(
        `http://localhost:3000/api/email/unsubscribe?token=${encodeURIComponent(unsubToken)}`,
        { method: "POST" }
      )
    );
    expect(unsubRes.status).toBe(200);
    const [unsubUser] = await db
      .select({ marketingUnsubscribedAt: users.marketingUnsubscribedAt })
      .from(users)
      .where(eq(users.id, winback.userId));
    expect(unsubUser.marketingUnsubscribedAt).not.toBeNull();

    // Resend bounce webhook sets emailBouncedAt
    const bounceBody = JSON.stringify({
      type: "email.bounced",
      data: { to: [lapsed.email] },
    });
    const bounceTs = String(Math.floor(Date.now() / 1000));
    const bounceId = uniqueTestId("svix");
    const bounceRes = await resendWebhookPost(
      new Request("http://localhost:3000/api/webhooks/resend", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "svix-id": bounceId,
          "svix-timestamp": bounceTs,
          "svix-signature": signStandardWebhookPayload({
            webhookId: bounceId,
            webhookTimestamp: bounceTs,
            rawBody: bounceBody,
            secret: testResendSecret,
          }),
        },
        body: bounceBody,
      })
    );
    expect(bounceRes.status).toBe(200);

    const [bouncedUser] = await db
      .select({ emailBouncedAt: users.emailBouncedAt })
      .from(users)
      .where(eq(users.id, lapsed.userId));
    expect(bouncedUser.emailBouncedAt).not.toBeNull();
  });
});
