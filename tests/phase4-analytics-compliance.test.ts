import "dotenv/config";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as beaconPost } from "@/app/api/e/route";
import { proxy } from "@/proxy";
import { getDb } from "@/db";
import {
  blocks,
  profiles,
  sessions,
  uploads,
  users,
  workspaceMembers,
  workspaces,
} from "@/db/schema";
import {
  ensureMonthlyAnalyticsPartitions,
  flushAnalyticsEventsBatch,
  getProfileAnalytics,
} from "@/lib/analytics/pipeline";
import { purgeExpiredDeletedAccounts } from "@/lib/compliance/hard-delete";
import { renderBioResponseForSlug } from "@/lib/renderer/serve-bio";
import { createDefaultTheme } from "@/lib/schemas/bio";
import type { ObjectStorageAdapter } from "@/lib/storage/s3";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("Phase 4: Analytics beacon, partitioned rollups, Lite mode guards, pixels & compliance", () => {
  const createdUserIds: string[] = [];

  async function createCallerForUser(user: {
    id: string;
    email: string;
    name: string;
    timezone?: string;
  }) {
    const ctx = await createTRPCContext({
      headers: new Headers(),
      skipRateLimit: true,
      userOverride: {
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: true,
        role: "USER",
        timezone: user.timezone ?? "Asia/Kolkata",
        twoFactorEnabled: false,
      },
    });
    return createCaller(ctx);
  }

  async function seedUserAndProfile(options: {
    status: "ACTIVE" | "LITE";
    accessExpiresAt: Date;
    trackingPixels?: { metaPixelId?: string; gaMeasurementId?: string };
    timezone?: string;
  }) {
    const db = getDb();
    const id = uniqueTestId("p4a");
    const userId = `u-${id}`;
    const email = `${id}@example.com`;
    const slug = `${id}-bio`;

    await db.insert(users).values({
      id: userId,
      name: "Analytics Creator",
      email,
      emailVerified: true,
      timezone: options.timezone ?? "Asia/Kolkata",
    });
    createdUserIds.push(userId);

    const [ws] = await db
      .insert(workspaces)
      .values({
        name: "Analytics Studio",
        ownerId: userId,
        plan: "PRO",
        subscriptionStatus: options.status,
        accessExpiresAt: options.accessExpiresAt,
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
        displayName: "Analytics Creator",
        bio: "Testing analytics and compliance",
        theme: createDefaultTheme(),
        trackingPixels: options.trackingPixels ?? {},
        isNoindex: false,
      })
      .returning();

    const [linkBlock] = await db
      .insert(blocks)
      .values({
        profileId: profile.id,
        type: "LINK",
        layout: "button",
        title: "Portfolio",
        url: "https://example.org/portfolio",
        orderKey: "000001",
        data: { v: 1, openInNewTab: true },
      })
      .returning();

    return { userId, email, workspace: ws, profile, linkBlock };
  }

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    await cleanupUsersByIds(createdUserIds);
  });

  it("filters bots and deduplicates on /_e with zero cookies, flushes to partitioned analytics_events + rollups, groups by IST day, and rotates >90d partitions", async () => {
    const rewriteRes = proxy(new NextRequest("http://localhost:3000/_e", { method: "POST" }));
    expect(rewriteRes.headers.get("x-middleware-rewrite")).toContain("/api/e");

    const db = getDb();
    const seeded = await seedUserAndProfile({
      status: "ACTIVE",
      accessExpiresAt: new Date(Date.now() + 30 * DAY_MS),
      timezone: "Asia/Kolkata",
    });

    const uniqueIp = `198.51.100.${Math.floor(Math.random() * 200) + 20}`;
    const browserUa = `Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Test/${uniqueTestId("ua")}`;

    // 1. Bot request returns 204 silently and sets zero cookies
    const botRes = await beaconPost(
      new Request("http://localhost:3000/_e", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)",
          "x-forwarded-for": uniqueIp,
        },
        body: JSON.stringify({ p: seeded.profile.id, t: "v", m: "F", r: "" }),
      })
    );
    expect(botRes.status).toBe(204);
    expect(botRes.headers.get("set-cookie")).toBeNull();

    // 2. Real visitor view + duplicate view within 30m + link click
    const viewReqInit = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": browserUa,
        "x-forwarded-for": uniqueIp,
        "cf-ipcountry": "IN",
      },
      body: JSON.stringify({
        p: seeded.profile.id,
        t: "v",
        m: "F",
        r: "https://instagram.com/creator",
      }),
    };
    const v1 = await beaconPost(new Request("http://localhost:3000/_e", viewReqInit));
    const v2 = await beaconPost(new Request("http://localhost:3000/_e", viewReqInit));
    expect(v1.status).toBe(204);
    expect(v2.status).toBe(204);
    expect(v1.headers.get("set-cookie")).toBeNull();

    const clickRes = await beaconPost(
      new Request("http://localhost:3000/_e", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": browserUa,
          "x-forwarded-for": uniqueIp,
        },
        body: JSON.stringify({
          p: seeded.profile.id,
          t: "c",
          b: seeded.linkBlock.id,
          m: "F",
          r: "https://instagram.com/creator",
        }),
      })
    );
    expect(clickRes.status).toBe(204);

    // 3. Flush batch from Redis -> partitioned analytics_events + analytics_hourly_rollups
    const flush = await flushAnalyticsEventsBatch({ db });
    expect(flush.inserted).toBeGreaterThanOrEqual(2);

    // Verify raw partitioned table has exactly 1 deduplicated VIEW + 1 CLICK for this profile
    const rawCounts = await db.execute(sql`
      SELECT event_type, count(*)::int AS cnt
      FROM "analytics_events"
      WHERE "profile_id" = ${seeded.profile.id}::uuid
      GROUP BY event_type
    `);
    const countsByType = new Map<string, number>();
    for (const row of rawCounts.rows as Array<{ event_type: string; cnt: number }>) {
      countsByType.set(row.event_type, Number(row.cnt));
    }
    expect(countsByType.get("VIEW")).toBe(1);
    expect(countsByType.get("CLICK")).toBe(1);

    // 4. Timezone-aware IST rollup grouping + Lite totals-only lock
    const fullAnalytics = await getProfileAnalytics({
      db,
      profileId: seeded.profile.id,
      timezone: "Asia/Kolkata",
      days: 7,
      isLite: false,
    });
    expect(fullAnalytics.locked).toBe(false);
    expect(fullAnalytics.totals.views).toBe(1);
    expect(fullAnalytics.totals.clicks).toBe(1);
    expect(fullAnalytics.topLinks[0]?.blockId).toBe(seeded.linkBlock.id);
    expect(fullAnalytics.topReferrers[0]?.referrerHost).toBe("instagram.com");

    const liteAnalytics = await getProfileAnalytics({
      db,
      profileId: seeded.profile.id,
      timezone: "Asia/Kolkata",
      days: 7,
      isLite: true,
    });
    expect(liteAnalytics.locked).toBe(true);
    expect(liteAnalytics.totals.views).toBe(1);
    expect(liteAnalytics.dailySeries).toHaveLength(0);
    expect(liteAnalytics.topLinks).toHaveLength(0);

    // 5. Partition manager drops raw partitions older than 90 days
    await db.execute(
      sql.raw(
        `CREATE TABLE IF NOT EXISTS "analytics_events_2025_01" PARTITION OF "analytics_events" FOR VALUES FROM ('2025-01-01T00:00:00.000Z') TO ('2025-02-01T00:00:00.000Z')`
      )
    );
    const rotated = await ensureMonthlyAnalyticsPartitions({ db });
    expect(rotated.dropped).toContain("analytics_events_2025_01");
  });

  it("enforces Lite read-only guards (allowing liteLinkIds only), strips pixels in Lite mode, and supports data export + 30-day hard deletion with R2 cleanup", async () => {
    const db = getDb();
    const seeded = await seedUserAndProfile({
      status: "ACTIVE",
      accessExpiresAt: new Date(Date.now() + 14 * DAY_MS),
      trackingPixels: {
        metaPixelId: "123456789012345",
        gaMeasurementId: "G-ABC123DEF4",
      },
    });

    // 1. FULL mode renders consent-gated pixel bar + pixel CSP origins
    const fullRes = await renderBioResponseForSlug(seeded.profile.slug, { db });
    expect(fullRes.status).toBe(200);
    const fullHtml = await fullRes.text();
    expect(fullHtml).toContain("data-ll-consent-bar=");
    expect(fullHtml).toContain("123456789012345");
    expect(fullHtml).toContain(`data-ll-block-id="${seeded.linkBlock.id}"`);
    expect(fullRes.headers.get("content-security-policy")).toContain("connect.facebook.net");

    // 2. Switch workspace to LITE -> pixels & consent bar stripped completely
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "LITE",
        accessExpiresAt: new Date(Date.now() - 2 * DAY_MS),
      })
      .where(eq(workspaces.id, seeded.workspace.id));

    const liteRes = await renderBioResponseForSlug(seeded.profile.slug, { db });
    expect(liteRes.status).toBe(200);
    const liteHtml = await liteRes.text();
    expect(liteHtml).not.toContain("data-ll-consent-bar=");
    expect(liteHtml).not.toContain("123456789012345");
    expect(liteHtml).toContain("data-ll-lite-badge=");
    expect(liteRes.headers.get("content-security-policy")).not.toContain("connect.facebook.net");

    // 3. Lite mode server-side read-only enforcement
    const caller = await createCallerForUser({
      id: seeded.userId,
      email: seeded.email,
      name: "Analytics Creator",
    });

    await expect(
      caller.block.create({
        profileId: seeded.profile.id,
        type: "LINK",
        layout: "button",
        title: "Blocked in Lite",
        url: "https://example.org/blocked",
        data: { v: 1, openInNewTab: true },
      })
    ).rejects.toThrow(/Lite mode/i);

    await expect(
      caller.profile.update({
        profileId: seeded.profile.id,
        displayName: "Cannot rename in Lite",
      })
    ).rejects.toThrow(/Lite mode/i);

    // Updating liteLinkIds ONLY is permitted in Lite mode
    const updatedLite = await caller.profile.update({
      profileId: seeded.profile.id,
      liteLinkIds: [seeded.linkBlock.id],
    });
    expect(updatedLite.liteLinkIds).toEqual([seeded.linkBlock.id]);

    // 4. Data export (JSON + CSV)
    const exported = await caller.account.exportData();
    expect(exported.json).toContain(seeded.profile.slug);
    expect(exported.csv).toContain("profile_slug,profile_name,block_type");
    expect(exported.csv).toContain(seeded.profile.slug);

    // 5. Soft deletion revokes sessions & suspends profiles, then 30d hard-delete purges R2 + user
    await db.insert(sessions).values({
      id: uniqueTestId("sess"),
      token: uniqueTestId("tok"),
      userId: seeded.userId,
      expiresAt: new Date(Date.now() + DAY_MS),
    });
    await db.insert(uploads).values({
      workspaceId: seeded.workspace.id,
      uploadedByUserId: seeded.userId,
      r2Key: `uploads/${seeded.workspace.id}/orig.jpg`,
      publicUrl: "https://cdn.example.invalid/orig.jpg",
      mime: "image/jpeg",
      size: 2048,
      status: "READY",
      variants: {
        sm: {
          r2Key: `uploads/${seeded.workspace.id}/sm.webp`,
          publicUrl: "https://cdn.example.invalid/sm.webp",
          width: 240,
          height: 240,
          size: 800,
          mime: "image/webp",
        },
      },
    });

    const delResult = await caller.account.requestDeletion({
      confirmationPhrase: "DELETE MY ACCOUNT",
    });
    expect(delResult.deletedAt).toBeInstanceOf(Date);

    const remainingSessions = await db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, seeded.userId));
    expect(remainingSessions).toHaveLength(0);

    const deletedKeys: string[] = [];
    const mockStorage: ObjectStorageAdapter = {
      getObjectBuffer: async () => Buffer.alloc(0),
      putObjectBuffer: async (k) => k,
      deleteObject: async (k) => {
        deletedKeys.push(k);
      },
      getPublicUrl: (k) => k,
    };

    // Fast-forward deletedAt past 30-day grace and run hard-delete job
    await db
      .update(users)
      .set({ deletedAt: new Date(Date.now() - 35 * DAY_MS) })
      .where(eq(users.id, seeded.userId));

    const purgeSummary = await purgeExpiredDeletedAccounts({
      db,
      storage: mockStorage,
    });
    expect(purgeSummary.purgedUsers).toBeGreaterThanOrEqual(1);
    expect(deletedKeys).toContain(`uploads/${seeded.workspace.id}/orig.jpg`);
    expect(deletedKeys).toContain(`uploads/${seeded.workspace.id}/sm.webp`);

    const [goneUser] = await db
      .select()
      .from(users)
      .where(eq(users.id, seeded.userId));
    expect(goneUser).toBeUndefined();
  });
});
