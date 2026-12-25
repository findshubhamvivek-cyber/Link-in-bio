import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleCustomHostRequest } from "@/app/custom-host/route";
import { getEnv } from "@/config/env";
import { closeDb, getDb } from "@/db";
import { customDomains, featureFlags, linkScans, qrCodes, shortLinks, workspaces } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { exportUserAccountData } from "@/lib/compliance/hard-delete";
import {
  invalidateCustomDomainCache,
  normalizeAndValidateHostname,
  pollPendingCustomDomains,
} from "@/lib/domains/cloudflare-saas";
import { evaluateQrContrast, handleDynamicQrRedirect } from "@/lib/qr/generator";
import { closeRedis, getCacheRedis, getQueueRedis } from "@/lib/redis";
import { handleShortLinkRedirect } from "@/lib/shortlinks/service";
import { sha256Hex } from "@/lib/trust/crypto";
import { normalizeUrlForScan } from "@/lib/trust/web-risk";
import { proxy } from "@/proxy";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { closeQueues } from "@/worker/queues";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

describe("v1.1 Phase 3: Custom Domains (CF for SaaS), QR Studio & Branded Shortlinks", () => {
  const createdUserIds: string[] = [];
  const createdHostnames: string[] = [];
  const createdLinkScanHashes: string[] = [];
  const createdRedisKeys: string[] = [];

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    const db = getDb();
    const cacheRedis = getCacheRedis();
    const queueRedis = getQueueRedis();

    for (const host of createdHostnames) {
      await invalidateCustomDomainCache(host, cacheRedis);
    }
    for (const hash of createdLinkScanHashes) {
      await db.delete(linkScans).where(eq(linkScans.urlHash, hash));
    }
    for (const key of createdRedisKeys) {
      await queueRedis.del(key);
    }
    await cleanupUsersByIds(createdUserIds);
    await closeQueues();
    await closeRedis();
    await closeDb();
  });

  async function createSignedUpCaller(prefix: string) {
    const auth = getAuth();
    const email = `${uniqueTestId(prefix)}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: {
        name: "Phase 3 Creator",
        email,
        password: "StrongPassword123!",
      },
    });
    createdUserIds.push(signUp.user.id);
    const ctx = await createTRPCContext({
      headers: new Headers(),
      skipRateLimit: true,
      userOverride: {
        id: signUp.user.id,
        email,
        name: "Phase 3 Creator",
        emailVerified: true,
        role: "USER",
        timezone: "UTC",
        twoFactorEnabled: false,
      },
    });
    const caller = createCaller(ctx);
    const ws = await caller.workspace.current();
    return { userId: signUp.user.id, caller, workspaceId: ws.workspace.id };
  }

  it("gates custom domains to Pro, validates hostnames, polls Cloudflare SaaS to ACTIVE, routes via zero-IO proxy with Lite fallback, and exports in GDPR bundle", async () => {
    const db = getDb();
    const env = getEnv();
    const { userId, caller, workspaceId } = await createSignedUpCaller("v11dom");
    const slug = uniqueTestId("v11dom");
    const profileHost = `${slug}.example.org`;
    const shortHost = `go-${slug}.example.org`;
    createdHostnames.push(profileHost, shortHost);

    const profile = await caller.profile.create({
      slug,
      displayName: "Custom Domain Creator",
      bio: "Serving on my own domain",
    });

    await caller.profile.update({
      profileId: profile.id,
      vcardConfig: {
        enabled: true,
        fullName: "Custom Domain Creator",
        email: "hello@example.org",
      },
    });

    // Starter workspace cannot add custom domains
    await expect(
      caller.domain.create({
        hostname: profileHost,
        targetType: "PROFILE",
        profileId: profile.id,
      })
    ).rejects.toThrow(/Pro plan/i);

    // Upgrade workspace to PRO
    await db
      .update(workspaces)
      .set({
        plan: "PRO",
        profileLimit: env.DEFAULT_PRO_PROFILE_LIMIT,
        subscriptionStatus: "ACTIVE",
        accessExpiresAt: new Date(Date.now() + 30 * 86400 * 1000),
      })
      .where(eq(workspaces.id, workspaceId));

    // Hostname validator rejects IPs, wildcards, internal/test TLDs, and platform host
    expect(() => normalizeAndValidateHostname("192.168.1.1")).toThrow(/IP addresses/i);
    expect(() => normalizeAndValidateHostname("*.brand.example.org")).toThrow(/Wildcard/i);
    expect(() => normalizeAndValidateHostname("mysite.local")).toThrow(/top-level domain/i);
    expect(() => normalizeAndValidateHostname("mysite.test")).toThrow(/top-level domain/i);

    // Create PROFILE custom domain (unconfigured CF falls back gracefully to PENDING_DNS)
    const createdDomain = await caller.domain.create({
      hostname: `HTTPS://${profileHost.toUpperCase()}/`,
      targetType: "PROFILE",
      profileId: profile.id,
    });
    expect(createdDomain.hostname).toBe(profileHost);
    expect(createdDomain.status).toBe("PENDING_DNS");

    // Duplicate hostname rejected
    await expect(
      caller.domain.create({
        hostname: profileHost,
        targetType: "PROFILE",
        profileId: profile.id,
      })
    ).rejects.toThrow(/already connected/i);

    // Poll 1: Cloudflare returns pending_validation + TXT ownership record -> PENDING_SSL
    const cfPoll1 = await pollPendingCustomDomains({
      db,
      zoneId: "zone-test",
      apiToken: "token-test",
      fetcher: (async () =>
        new Response(
          JSON.stringify({
            success: true,
            result: {
              id: "cf-host-1",
              hostname: profileHost,
              status: "pending",
              ownership_verification: {
                type: "txt",
                name: `_cf-custom-hostname.${profileHost}`,
                value: "verify-token-abc",
              },
              ssl: { status: "pending_validation" },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )) as typeof fetch,
    });
    expect(cfPoll1.checked).toBeGreaterThanOrEqual(1);

    const [afterPoll1] = await db
      .select()
      .from(customDomains)
      .where(eq(customDomains.id, createdDomain.id));
    expect(afterPoll1?.status).toBe("PENDING_SSL");
    expect(afterPoll1?.cfHostnameId).toBe("cf-host-1");
    expect(afterPoll1?.txtValue).toBe("verify-token-abc");

    // Poll 2: Cloudflare returns active + ssl.active -> ACTIVE
    const cfPoll2 = await pollPendingCustomDomains({
      db,
      zoneId: "zone-test",
      apiToken: "token-test",
      fetcher: (async () =>
        new Response(
          JSON.stringify({
            success: true,
            result: {
              id: "cf-host-1",
              hostname: profileHost,
              status: "active",
              ssl: { status: "active" },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )) as typeof fetch,
    });
    expect(cfPoll2.activated).toBeGreaterThanOrEqual(1);

    const [afterPoll2] = await db
      .select()
      .from(customDomains)
      .where(eq(customDomains.id, createdDomain.id));
    expect(afterPoll2?.status).toBe("ACTIVE");
    expect(afterPoll2?.verifiedAt).not.toBeNull();

    // Zero-IO proxy rewrites custom domain requests to /custom-host with forwarding headers
    const proxyRes = proxy(
      new NextRequest(`https://${profileHost}/`, {
        headers: { host: profileHost },
      })
    );
    expect(proxyRes.headers.get("x-middleware-rewrite")).toContain("/custom-host");

    // Direct custom-host handler serves full bio HTML with shared Cache-Tag (p-<id>, d-<id>)
    const bioRes = await handleCustomHostRequest(
      new Request(`https://${profileHost}/`, {
        headers: {
          "x-ll-custom-host": profileHost,
          "x-ll-custom-path": "/",
        },
      }),
      { db }
    );
    expect(bioRes.status).toBe(200);
    const cacheTag = bioRes.headers.get("Cache-Tag") ?? "";
    expect(cacheTag).toContain(`p-${profile.id}`);
    expect(cacheTag).toContain(`d-${createdDomain.id}`);
    const bioHtml = await bioRes.text();
    expect(bioHtml).toContain("Custom Domain Creator");

    // /vcf works on custom domain with domain cache tag
    const vcfRes = await handleCustomHostRequest(
      new Request(`https://${profileHost}/vcf`, {
        headers: {
          "x-ll-custom-host": profileHost,
          "x-ll-custom-path": "/vcf",
        },
      }),
      { db }
    );
    expect(vcfRes.status).toBe(200);
    expect(vcfRes.headers.get("Content-Type")).toContain("text/vcard");
    expect(vcfRes.headers.get("Cache-Tag")).toContain(`d-${createdDomain.id}`);

    // Lite mode degradation on PROFILE custom domain: 302 fallback to PUBLIC_URL/<slug>
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "LITE",
        accessExpiresAt: new Date(Date.now() - 3600 * 1000),
      })
      .where(eq(workspaces.id, workspaceId));

    const liteRes = await handleCustomHostRequest(
      new Request(`https://${profileHost}/`, {
        headers: {
          "x-ll-custom-host": profileHost,
          "x-ll-custom-path": "/",
        },
      }),
      { db }
    );
    expect(liteRes.status).toBe(302);
    expect(liteRes.headers.get("Location")).toBe(
      `${env.PUBLIC_URL.replace(/\/$/, "")}/${slug}`
    );
    expect(liteRes.headers.get("Cache-Tag")).toContain(`d-${createdDomain.id}`);

    // Restore FULL Pro access, add a SHORTLINK custom domain, and test branded /<code> redirect
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "ACTIVE",
        accessExpiresAt: new Date(Date.now() + 30 * 86400 * 1000),
      })
      .where(eq(workspaces.id, workspaceId));

    const shortDomain = await caller.domain.create({
      hostname: shortHost,
      targetType: "SHORTLINK",
      profileId: profile.id,
    });
    await db
      .update(customDomains)
      .set({ status: "ACTIVE", sslStatus: "active", verifiedAt: new Date() })
      .where(eq(customDomains.id, shortDomain.id));
    await invalidateCustomDomainCache(shortHost);

    const brandedLink = await caller.shortlink.create({
      title: "Branded Promo",
      destinationUrl: "https://example.org/promo",
      code: "promo",
      profileId: profile.id,
      domainId: shortDomain.id,
    });
    expect(brandedLink.publicUrl).toBe(`https://${shortHost}/promo`);

    const customShortRes = await handleCustomHostRequest(
      new Request(`https://${shortHost}/promo`, {
        headers: {
          "x-ll-custom-host": shortHost,
          "x-ll-custom-path": "/promo",
          "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        },
      }),
      { db }
    );
    expect(customShortRes.status).toBe(302);
    expect(customShortRes.headers.get("Location")).toBe("https://example.org/promo");

    // GDPR export includes customDomains, shortLinks, and qrCodes arrays
    const exported = await exportUserAccountData(db, userId);
    expect(exported.bundle.customDomains.some((d) => d.hostname === profileHost)).toBe(true);
    expect(exported.bundle.shortLinks.some((s) => s.code === "promo")).toBe(true);
    expect(Array.isArray(exported.bundle.qrCodes)).toBe(true);
  });

  it("enforces Web Risk & reserved codes on shortlinks, increments clicks, queues SHORTLINK_CLICK analytics, and preserves Lite mode redirect continuity", async () => {
    const db = getDb();
    const queueRedis = getQueueRedis();
    const analyticsKey = `test:analytics:${uniqueTestId("sl")}`;
    createdRedisKeys.push(analyticsKey);

    const { caller, workspaceId } = await createSignedUpCaller("v11sl");
    const slug = uniqueTestId("v11sl");
    const profile = await caller.profile.create({
      slug,
      displayName: "Shortlink Creator",
      bio: "Testing branded shortlinks",
    });

    // Save current web_risk_enforce_block flag and enable temporarily to prove Web Risk block
    const [existingFlag] = await db
      .select()
      .from(featureFlags)
      .where(eq(featureFlags.key, "web_risk_enforce_block"))
      .limit(1);

    const evilUrl = `https://malicious-${slug}.invalid/phish`;
    const evilUrlNormalized = normalizeUrlForScan(evilUrl);
    const evilUrlHash = sha256Hex(evilUrlNormalized);
    createdLinkScanHashes.push(evilUrlHash);

    try {
      await db
        .insert(featureFlags)
        .values({ key: "web_risk_enforce_block", enabled: true })
        .onConflictDoUpdate({
          target: featureFlags.key,
          set: { enabled: true },
        });

      await db
        .insert(linkScans)
        .values({
          urlHash: evilUrlHash,
          normalizedUrl: evilUrlNormalized,
          verdict: "SOCIAL_ENGINEERING",
          threatTypes: ["SOCIAL_ENGINEERING"],
          scannedAt: new Date(),
          expiresAt: new Date(Date.now() + 3600 * 1000),
        })
        .onConflictDoUpdate({
          target: linkScans.urlHash,
          set: {
            verdict: "SOCIAL_ENGINEERING",
            threatTypes: ["SOCIAL_ENGINEERING"],
            expiresAt: new Date(Date.now() + 3600 * 1000),
          },
        });

      await expect(
        caller.shortlink.create({
          title: "Unsafe Link",
          destinationUrl: evilUrl,
          profileId: profile.id,
        })
      ).rejects.toThrow(/flagged as unsafe/i);
    } finally {
      await db
        .insert(featureFlags)
        .values({
          key: "web_risk_enforce_block",
          enabled: existingFlag?.enabled ?? false,
        })
        .onConflictDoUpdate({
          target: featureFlags.key,
          set: { enabled: existingFlag?.enabled ?? false },
        });
    }

    // Reserved slug rejected on platform shortlink
    await expect(
      caller.shortlink.create({
        title: "Reserved Attempt",
        destinationUrl: "https://example.org/ok",
        code: "dashboard",
      })
    ).rejects.toThrow(/reserved/i);

    const customCode = `launch-${slug.slice(-6)}`;
    const created = await caller.shortlink.create({
      title: "Launch Deal",
      destinationUrl: "https://example.org/launch-deal",
      code: customCode,
      profileId: profile.id,
    });
    expect(created.code).toBe(customCode);

    // Duplicate code rejected
    await expect(
      caller.shortlink.create({
        title: "Duplicate Deal",
        destinationUrl: "https://example.org/other",
        code: customCode,
      })
    ).rejects.toThrow(/already in use/i);

    // Redirect route returns 302, increments click_count, and queues SHORTLINK_CLICK
    const redirRes = await handleShortLinkRedirect(
      new Request(`http://localhost:3000/s/${customCode}`, {
        headers: {
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
          referer: "https://instagram.com/creator",
        },
      }),
      customCode,
      { domainId: null, db, queueRedis, analyticsListKey: analyticsKey }
    );
    expect(redirRes.status).toBe(302);
    expect(redirRes.headers.get("Location")).toBe("https://example.org/launch-deal");

    const [updatedLink] = await db
      .select()
      .from(shortLinks)
      .where(eq(shortLinks.id, created.id));
    expect(updatedLink?.clickCount).toBe(1);

    const queuedEvents = await queueRedis.lrange(analyticsKey, 0, -1);
    expect(queuedEvents.length).toBe(1);
    const parsedEvent = JSON.parse(queuedEvents[0]) as { eventType: string; blockId: string | null };
    expect(parsedEvent.eventType).toBe("SHORTLINK_CLICK");
    expect(parsedEvent.blockId).toBe(created.id);

    // Lite mode continuity: existing shortlink keeps redirecting while Studio create is blocked
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "LITE",
        accessExpiresAt: new Date(Date.now() - 3600 * 1000),
      })
      .where(eq(workspaces.id, workspaceId));

    const liteRedir = await handleShortLinkRedirect(
      new Request(`http://localhost:3000/s/${customCode}`, {
        headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64)" },
      }),
      customCode,
      { domainId: null, db, queueRedis, analyticsListKey: analyticsKey }
    );
    expect(liteRedir.status).toBe(302);
    expect(liteRedir.headers.get("Location")).toBe("https://example.org/launch-deal");

    await expect(
      caller.shortlink.create({
        title: "Blocked In Lite",
        destinationUrl: "https://example.org/blocked",
      })
    ).rejects.toThrow(/Lite mode/i);
  });

  it("renders custom SVG & 1024px PNG QR assets, evaluates WCAG contrast, retargets dynamic QRs without changing URL, blocks static retarget, and tracks QR_SCAN in Lite mode", async () => {
    const db = getDb();
    const queueRedis = getQueueRedis();
    const analyticsKey = `test:analytics:${uniqueTestId("qr")}`;
    createdRedisKeys.push(analyticsKey);

    const { caller, workspaceId } = await createSignedUpCaller("v11qr");
    const slug = uniqueTestId("v11qr");
    const profile = await caller.profile.create({
      slug,
      displayName: "QR Studio Creator",
      bio: "Testing dynamic QR Studio",
    });

    // WCAG contrast validation
    const goodContrast = evaluateQrContrast({
      fgColor: "#222222",
      fgGradientEnd: null,
      bgColor: "#FFFFFF",
    });
    expect(goodContrast.scannable).toBe(true);
    expect(goodContrast.ratio).toBeGreaterThan(10);

    const badContrast = evaluateQrContrast({
      fgColor: "#CCCCCC",
      fgGradientEnd: null,
      bgColor: "#FFFFFF",
    });
    expect(badContrast.scannable).toBe(false);
    expect(badContrast.warning).toMatch(/Low contrast/i);

    // Create Dynamic QR with custom geometry, gradient, and pill frame
    const dynamicQr = await caller.qr.create({
      name: "Event Badge QR",
      isDynamic: true,
      targetType: "CUSTOM_URL",
      profileId: profile.id,
      destinationUrl: "https://example.org/event-v1",
      design: {
        v: 1,
        moduleShape: "dots",
        eyeFrameShape: "circle",
        eyePupilShape: "dot",
        fgColor: "#E05A47",
        fgGradientEnd: "#222222",
        bgColor: "#FFFFFF",
        frameStyle: "pill_bottom",
        frameLabel: "Scan badge",
      },
    });
    expect(dynamicQr.isDynamic).toBe(true);
    expect(dynamicQr.shortCode).toBeTruthy();

    // Export vector SVG + raster PNG via Sharp
    const svgAsset = await caller.qr.exportAsset({
      qrCodeId: dynamicQr.id,
      format: "svg",
    });
    expect(svgAsset.mime).toBe("image/svg+xml");
    expect(svgAsset.content).toContain("<linearGradient");
    expect(svgAsset.content).toContain("Scan badge");

    const pngAsset = await caller.qr.exportAsset({
      qrCodeId: dynamicQr.id,
      format: "png",
      width: 512,
    });
    expect(pngAsset.mime).toBe("image/png");
    const pngBytes = Buffer.from(pngAsset.content, "base64");
    expect(pngBytes.subarray(0, 4).toString("hex")).toBe("89504e47"); // PNG magic header

    // Scan /q/<code> -> 302 to v1, scan_count = 1, QR_SCAN queued
    const scan1 = await handleDynamicQrRedirect(
      new Request(`http://localhost:3000/q/${dynamicQr.shortCode}`, {
        headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" },
      }),
      dynamicQr.shortCode!,
      { db, queueRedis, analyticsListKey: analyticsKey }
    );
    expect(scan1.status).toBe(302);
    expect(scan1.headers.get("Location")).toBe("https://example.org/event-v1");

    // Retarget Dynamic QR without changing shortCode
    const retargeted = await caller.qr.update({
      qrCodeId: dynamicQr.id,
      destinationUrl: "https://example.org/event-v2",
    });
    expect(retargeted.shortCode).toBe(dynamicQr.shortCode);

    // Put workspace in Lite mode and confirm /q/<code> STILL redirects to v2
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "LITE",
        accessExpiresAt: new Date(Date.now() - 3600 * 1000),
      })
      .where(eq(workspaces.id, workspaceId));

    const scan2 = await handleDynamicQrRedirect(
      new Request(`http://localhost:3000/q/${dynamicQr.shortCode}`, {
        headers: { "user-agent": "Mozilla/5.0 (Linux; Android 15)" },
      }),
      dynamicQr.shortCode!,
      { db, queueRedis, analyticsListKey: analyticsKey }
    );
    expect(scan2.status).toBe(302);
    expect(scan2.headers.get("Location")).toBe("https://example.org/event-v2");

    const [qrRow] = await db.select().from(qrCodes).where(eq(qrCodes.id, dynamicQr.id));
    expect(qrRow?.scanCount).toBe(2);

    const qrEvents = await queueRedis.lrange(analyticsKey, 0, -1);
    expect(qrEvents.length).toBe(2);
    expect((JSON.parse(qrEvents[0]) as { eventType: string }).eventType).toBe("QR_SCAN");

    // Restore FULL access and confirm Static QR rejects destination retargeting
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "ACTIVE",
        accessExpiresAt: new Date(Date.now() + 30 * 86400 * 1000),
      })
      .where(eq(workspaces.id, workspaceId));

    const staticQr = await caller.qr.create({
      name: "Static Flyer QR",
      isDynamic: false,
      targetType: "CUSTOM_URL",
      destinationUrl: "https://example.org/static-flyer",
    });
    expect(staticQr.shortCode).toBeNull();

    await expect(
      caller.qr.update({
        qrCodeId: staticQr.id,
        destinationUrl: "https://example.org/changed",
      })
    ).rejects.toThrow(/Static QR codes cannot change destination/i);
  });
});
