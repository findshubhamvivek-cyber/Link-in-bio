import { eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as postClaimComplete } from "@/app/api/claim/complete/route";
import { POST as postClaimSendCode } from "@/app/api/claim/send-code/route";
import { GET as getPreviewRoute } from "@/app/p/[token]/route";
import { sanitizeNextPath } from "@/app/login/page";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { getEnv } from "@/config/env";
import { closeDb, getDb } from "@/db";
import {
  adminAuditLog,
  analyticsHourlyRollups,
  blocks,
  coupons,
  linkScans,
  profiles,
  prospectClaims,
  slugRedirects,
  uploads,
  users,
  workspaces,
} from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { getPurgeBacklogSize } from "@/lib/cache/purge-batcher";
import {
  createProspectPage,
  sendClaimVerificationCode,
} from "@/lib/growth/claim-service";
import {
  formatCouponsCsv,
  generateCouponBatch,
  redeemCouponForWorkspace,
} from "@/lib/growth/coupons";
import {
  isPathAllowedByRobots,
  isPrivateOrReservedIp,
} from "@/lib/growth/importer";
import { closeRedis, getCacheRedis } from "@/lib/redis";
import { renderBioResponseForSlug } from "@/lib/renderer/serve-bio";
import type { ObjectStorageAdapter } from "@/lib/storage/s3";
import { evaluateContentRules } from "@/lib/trust/content-rules";
import { isDisposableEmail } from "@/lib/trust/disposable-email";
import { isTrustedMutationOrigin } from "@/lib/trust/origin";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { matchesSlugWatchlist, validateSlugSyntax } from "@/lib/trust/slug";
import { proxy, stripPort } from "@/proxy";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { processUploadedImage } from "@/worker/processors/image-processor";
import { processLinkScanJob } from "@/worker/processors/link-scan-processor";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

describe("Audit Hardening: Phases 1–3 Security, Concurrency, Media, Claim & Funnel Invariants", () => {
  const createdUserIds: string[] = [];
  const createdClaimIds: string[] = [];
  const createdCouponIds: string[] = [];
  let adminUserId = "";
  let adminEmail = "";

  async function createTestUser(label: string, role: "USER" | "ADMIN" = "USER") {
    const db = getDb();
    const email = `${uniqueTestId(label)}@example.com`;
    const signUp = await getAuth().api.signUpEmail({
      body: { name: `Audit ${label}`, email, password: "StrongPassword!2026" },
    });
    createdUserIds.push(signUp.user.id);
    if (role === "ADMIN") {
      await db
        .update(users)
        .set({ role: "ADMIN", twoFactorEnabled: true, emailVerified: true })
        .where(eq(users.id, signUp.user.id));
    }
    const [ws] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.ownerId, signUp.user.id))
      .limit(1);
    return { userId: signUp.user.id, email, workspace: ws! };
  }

  beforeAll(async () => {
    await ensureSeeded();
    const admin = await createTestUser("hardeningadmin", "ADMIN");
    adminUserId = admin.userId;
    adminEmail = admin.email;
  });

  afterAll(async () => {
    const db = getDb();
    if (createdCouponIds.length > 0) {
      await db.delete(coupons).where(inArray(coupons.id, createdCouponIds));
    }
    if (createdClaimIds.length > 0) {
      const claimRows = await db
        .select({ profileId: prospectClaims.profileId })
        .from(prospectClaims)
        .where(inArray(prospectClaims.id, createdClaimIds));
      const profileIds = claimRows
        .map((r) => r.profileId)
        .filter((id): id is string => Boolean(id));
      if (profileIds.length > 0) {
        await db.delete(profiles).where(inArray(profiles.id, profileIds));
      }
      await db.delete(prospectClaims).where(inArray(prospectClaims.id, createdClaimIds));
    }
    if (adminUserId) {
      await db.delete(adminAuditLog).where(eq(adminAuditLog.adminId, adminUserId));
    }
    await cleanupUsersByIds(createdUserIds);
    await closeRedis();
    await closeDb();
  });

  it("enforces hardened CSRF, disposable email, slug/content rules, proxy routing, IPv6 SSRF, and RFC 9309 robots.txt", async () => {
    const env = getEnv();
    const db = getDb();

    // 1. CSRF checks: reject Sec-Fetch-Site: cross-site, scheme downgrade, and untrusted custom domain
    expect(
      isTrustedMutationOrigin(
        new Request(`${env.APP_URL}/api/trpc/profile.create`, {
          method: "POST",
          headers: {
            Origin: new URL(env.APP_URL).origin,
            "Sec-Fetch-Site": "cross-site",
          },
        })
      )
    ).toBe(false);

    expect(
      isTrustedMutationOrigin(
        new Request(`${env.APP_URL}/api/trpc/profile.create`, {
          method: "POST",
          headers: { Origin: "https://evil-custom-domain.example" },
        })
      )
    ).toBe(false);

    expect(
      isTrustedMutationOrigin(
        new Request(`${env.APP_URL}/api/trpc/profile.create`, {
          method: "POST",
          headers: { Origin: new URL(env.APP_URL).origin },
        })
      )
    ).toBe(true);

    // 2. Disposable email subdomain & trailing-dot normalization
    expect(await isDisposableEmail("creator@sub.mailinator.com", db)).toBe(true);
    expect(await isDisposableEmail("creator@mailinator.com.", db)).toBe(true);
    expect(await isDisposableEmail("creator@realdomain.example", db)).toBe(false);

    // 3. Slug syntax, watchlist, and content rules
    expect(validateSlugSyntax("xn--punycode").valid).toBe(false);
    expect(validateSlugSyntax("double--dash").valid).toBe(false);
    expect(validateSlugSyntax("double__under").valid).toBe(false);
    expect(matchesSlugWatchlist("paypal-support")?.pattern).toBe("paypal");

    const scamEval = evaluateContentRules({
      texts: ["Send ETH now to double your btc guaranteed!"],
      urls: ["https://bit.ly/3xyz?url=https://evil.example/login"],
    });
    expect(scamEval.flagged).toBe(true);
    expect(scamEval.reasons.length).toBeGreaterThanOrEqual(2);

    // 4. Open-redirect path sanitizer
    expect(sanitizeNextPath("//evil.com/phish")).toBe("/dashboard");
    expect(sanitizeNextPath("/\\evil.com")).toBe("/dashboard");
    expect(sanitizeNextPath("/dashboard?tab=billing")).toBe("/dashboard?tab=billing");

    // 5. Proxy IPv6 stripPort, custom-domain isolation, /claim -> APP_URL, /settings alias, and no-store
    expect(stripPort("[::1]:3000")).toBe("::1");
    expect(stripPort("app.example.com:443, proxy.internal")).toBe("app.example.com");

    const customPricingRes = proxy(
      new NextRequest("https://creator.custom-site.test/pricing", {
        headers: { host: "creator.custom-site.test" },
      })
    );
    expect(customPricingRes.headers.get("x-middleware-rewrite")).toContain("/custom-host");

    const settingsRedirect = proxy(
      new NextRequest(`${env.APP_URL}/settings`, {
        headers: { host: env.APP_HOST },
      })
    );
    expect(settingsRedirect.status).toBe(307);
    expect(settingsRedirect.headers.get("location")).toContain("/dashboard?tab=settings");
    expect(settingsRedirect.headers.get("cache-control")).toBe("private, no-store");

    // 6. IPv6 transition/reserved SSRF blocking & RFC 9309 robots.txt
    for (const ip of [
      "64:ff9b::169.254.169.254",
      "64:ff9b:1::1",
      "2002:7f00:0001::1",
      "2001:0000:4136:e378::1",
      "2001:db8::1",
      "100::1",
    ]) {
      expect(isPrivateOrReservedIp(ip)).toBe(true);
    }
    expect(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);

    const robotsDoc = [
      "User-agent: Googlebot",
      "User-agent: LinkleaseImporter",
      "Disallow: /secret/*.html$",
      "Allow: /secret/public.html$",
      "",
      "User-agent: *",
      "Disallow: /",
    ].join("\n");
    expect(isPathAllowedByRobots(robotsDoc, "/creator", "LinkleaseImporter")).toBe(true);
    expect(isPathAllowedByRobots(robotsDoc, "/secret/private.html", "LinkleaseImporter")).toBe(
      false
    );
    expect(isPathAllowedByRobots(robotsDoc, "/secret/public.html", "LinkleaseImporter")).toBe(
      true
    );

    // 7. Dynamic SEO metadata routes
    const robotsCfg = robots();
    expect(robotsCfg.sitemap).toContain("/sitemap.xml");
    const sitemapEntries = await sitemap();
    expect(sitemapEntries.some((e) => e.url.endsWith("/pricing"))).toBe(true);
  });

  it("hardens rate-limit TTL recovery, block reorder/folder restore, self-redirect cleanup, EXIF deletion, and abuse moderation", async () => {
    const db = getDb();
    const cacheRedis = getCacheRedis();

    // 1. Rate-limit TTL recovery on redis-cache (if key lost TTL / PTTL == -1)
    const rlId = uniqueTestId("ttlrec");
    const rlKey = `rl:test_ttl:${rlId}`;
    await cacheRedis.set(rlKey, "1"); // no expiry -> PTTL == -1
    const rlResult = await checkRateLimit({
      namespace: "test_ttl",
      identifier: rlId,
      limit: 5,
      windowSeconds: 60,
    });
    expect(rlResult.allowed).toBe(true);
    const pttlAfter = await cacheRedis.pttl(rlKey);
    expect(pttlAfter).toBeGreaterThan(0);
    await cacheRedis.del(rlKey);

    // 2. Create user + profile, verify A -> B -> A slug rename clears self-redirect
    const owner = await createTestUser("p2hard");
    const caller = createCaller(
      await createTRPCContext({
        headers: new Headers(),
        skipRateLimit: true,
        userOverride: {
          id: owner.userId,
          email: owner.email,
          name: "Audit Owner",
          emailVerified: true,
          role: "USER",
          timezone: "UTC",
          twoFactorEnabled: false,
        },
      })
    );

    const slugA = uniqueTestId("sluga");
    const slugB = uniqueTestId("slugb");
    const profile = await caller.profile.create({
      slug: slugA,
      displayName: "Creator A",
      bio: "Bio",
    });

    await caller.profile.update({ profileId: profile.id, slug: slugB });
    await caller.profile.update({ profileId: profile.id, slug: slugA });

    const [staleSelfRedirect] = await db
      .select()
      .from(slugRedirects)
      .where(eq(slugRedirects.oldSlug, slugA));
    expect(staleSelfRedirect).toBeUndefined();

    // Verify public render forces Report link and emits OG/canonical tags
    const bioRes = await renderBioResponseForSlug(slugA, { db });
    expect(bioRes.status).toBe(200);
    const bioHtml = await bioRes.text();
    expect(bioHtml).toContain(`rel="canonical"`);
    expect(bioHtml).toContain(`property="og:title"`);
    expect(bioHtml).toContain("ll-report-link");

    // 3. Block reorder rejects folder-in-folder and preserves omitted siblings; folder restore restores children
    const folder1 = await caller.block.create({
      profileId: profile.id,
      type: "FOLDER",
      title: "Folder One",
      data: { v: 1, defaultOpen: true },
    });
    const folder2 = await caller.block.create({
      profileId: profile.id,
      type: "FOLDER",
      title: "Folder Two",
      data: { v: 1, defaultOpen: true },
    });
    const link1 = await caller.block.create({
      profileId: profile.id,
      type: "LINK",
      title: "Link One",
      url: "https://example.org/one",
      data: { v: 1, openInNewTab: true },
    });
    const childLink = await caller.block.create({
      profileId: profile.id,
      parentFolderId: folder1.id,
      type: "LINK",
      title: "Inside Folder",
      url: "https://example.org/child",
      data: { v: 1, openInNewTab: true },
    });

    await expect(
      caller.block.reorder({
        profileId: profile.id,
        parentFolderId: folder1.id,
        orderedBlockIds: [folder2.id],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // Partial reorder putting link1 first must preserve folder1 & folder2 after it with unique orderKeys
    await caller.block.reorder({
      profileId: profile.id,
      parentFolderId: null,
      orderedBlockIds: [link1.id],
    });
    const afterReorder = (await caller.block.list({ profileId: profile.id })).filter(
      (b) => !b.parentFolderId
    );
    expect(afterReorder[0]?.id).toBe(link1.id);
    expect(new Set(afterReorder.map((b) => b.orderKey)).size).toBe(afterReorder.length);

    // Delete & restore folder1 -> childLink must be restored together
    await caller.block.delete({ blockId: folder1.id });
    const trashedList = await caller.block.listTrash({ profileId: profile.id });
    expect(trashedList.some((b) => b.id === childLink.id)).toBe(true);

    await caller.block.restore({ blockId: folder1.id });
    const restoredList = await caller.block.list({ profileId: profile.id });
    expect(restoredList.some((b) => b.id === childLink.id && b.parentFolderId === folder1.id)).toBe(
      true
    );

    // 4. processUploadedImage deletes raw original, updates publicUrl to WebP, and marks profile dirty
    const pngBuffer = await sharp({
      create: { width: 120, height: 120, channels: 4, background: { r: 20, g: 120, b: 220, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const stored = new Map<string, Buffer>();
    const deletedKeys: string[] = [];
    const rawKey = `uploads/${owner.workspace.id}/orig/original.png`;
    stored.set(rawKey, pngBuffer);

    const mockStorage: ObjectStorageAdapter = {
      getObjectBuffer: async (key) => {
        const buf = stored.get(key);
        if (!buf) throw new Error(`Missing ${key}`);
        return buf;
      },
      putObjectBuffer: async (key, body) => {
        stored.set(key, body);
        return `https://cdn.example.test/${key}`;
      },
      deleteObject: async (key) => {
        deletedKeys.push(key);
        stored.delete(key);
      },
      getPublicUrl: (key) => `https://cdn.example.test/${key}`,
    };

    const [uploadRow] = await db
      .insert(uploads)
      .values({
        workspaceId: owner.workspace.id,
        uploadedByUserId: owner.userId,
        r2Key: rawKey,
        publicUrl: `https://cdn.example.test/${rawKey}`,
        mime: "image/png",
        size: pngBuffer.byteLength,
        status: "PENDING",
      })
      .returning();

    await db
      .update(profiles)
      .set({ avatarUploadId: uploadRow.id })
      .where(eq(profiles.id, profile.id));

    await processUploadedImage(uploadRow.id, { db, storage: mockStorage });
    expect(deletedKeys).toContain(rawKey);
    const [processedUpload] = await db
      .select()
      .from(uploads)
      .where(eq(uploads.id, uploadRow.id));
    expect(processedUpload?.status).toBe("READY");
    expect(processedUpload?.publicUrl.endsWith(".webp")).toBe(true);
    expect(await getPurgeBacklogSize()).toBeGreaterThan(0);

    // 5. processLinkScanJob disables unsafe block + creates OPEN abuse report; admin suspends profile in 1 click
    const unsafeUrl = `https://malware.example.test/${uniqueTestId("scan")}`;
    await db.update(blocks).set({ url: unsafeUrl }).where(eq(blocks.id, link1.id));
    const scanRes = await processLinkScanJob(
      { blockId: link1.id, url: unsafeUrl },
      {
        db,
        apiKey: "test-key",
        fetcher: async () =>
          new Response(JSON.stringify({ threat: { threatTypes: ["MALWARE"] } }), {
            status: 200,
          }),
      }
    );
    expect(scanRes.verdict).toBe("MALICIOUS");

    const [hiddenBlock] = await db
      .select({ isHidden: blocks.isHidden })
      .from(blocks)
      .where(eq(blocks.id, link1.id));
    expect(hiddenBlock?.isHidden).toBe(true);

    const adminCaller = createCaller(
      await createTRPCContext({
        headers: new Headers(),
        skipRateLimit: true,
        userOverride: {
          id: adminUserId,
          email: adminEmail,
          name: "Admin",
          emailVerified: true,
          role: "ADMIN",
          timezone: "UTC",
          twoFactorEnabled: true,
        },
      })
    );

    const reports = await adminCaller.admin.listAbuseReports({ status: "OPEN" });
    const autoReport = reports.items.find((r) => r.profileId === profile.id);
    expect(autoReport).toBeDefined();

    const actionRes = await adminCaller.admin.updateAbuseReportStatus({
      reportId: autoReport!.id,
      status: "ACTIONED",
      suspendProfile: true,
      note: "Confirmed malware link",
    });
    expect(actionRes.suspendedProfile).toBe(true);

    const [suspendedProfile] = await db
      .select({ isSuspended: profiles.isSuspended })
      .from(profiles)
      .where(eq(profiles.id, profile.id));
    expect(suspendedProfile?.isSuspended).toBe(true);

    await db.delete(linkScans).where(eq(linkScans.urlHash, scanRes.urlHash));
  });

  it("hardens /api/claim HTTP routes, 5-attempt OTP lockout, /p/[token] bot/post-claim redirect, paid coupon block, CSV formula escape, and SQL funnel metrics", async () => {
    const db = getDb();
    const env = getEnv();
    const slug = uniqueTestId("claimhttp");
    const batchTag = uniqueTestId("funnelbatch");

    const prospect = await createProspectPage({
      adminId: adminUserId,
      slug,
      displayName: "Claim HTTP Creator",
      batchTag,
      db,
    });
    createdClaimIds.push(prospect.claimId);

    // 1. Cross-subdomain URLs: claimUrl on APP_URL, previewUrl on PUBLIC_URL
    expect(prospect.claimUrl.startsWith(env.APP_URL.replace(/\/$/, ""))).toBe(true);
    expect(prospect.previewUrl.startsWith(env.PUBLIC_URL.replace(/\/$/, ""))).toBe(true);

    // 2. /p/[token] ignores bots and ?adminPreview=1, and emits Referrer-Policy: no-referrer
    const botPreview = await getPreviewRoute(
      new Request(`${env.PUBLIC_URL}/p/${prospect.previewToken}`, {
        headers: { "user-agent": "WhatsApp/2.23.20.0" },
      }),
      { params: Promise.resolve({ token: prospect.previewToken }) }
    );
    expect(botPreview.status).toBe(200);
    expect(botPreview.headers.get("Referrer-Policy")).toBe("no-referrer");

    const qaPreview = await getPreviewRoute(
      new Request(`${env.PUBLIC_URL}/p/${prospect.previewToken}?adminPreview=1`, {
        headers: { "user-agent": "Mozilla/5.0" },
      }),
      { params: Promise.resolve({ token: prospect.previewToken }) }
    );
    expect(qaPreview.status).toBe(200);

    const [claimAfterIgnored] = await db
      .select()
      .from(prospectClaims)
      .where(eq(prospectClaims.id, prospect.claimId));
    expect(claimAfterIgnored?.previewViews).toBe(0);
    expect(claimAfterIgnored?.status).toBe("CREATED");

    // Human preview increments views & promotes to PREVIEW_VIEWED
    const humanPreview = await getPreviewRoute(
      new Request(`${env.PUBLIC_URL}/p/${prospect.previewToken}`, {
        headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
      }),
      { params: Promise.resolve({ token: prospect.previewToken }) }
    );
    expect(humanPreview.status).toBe(200);

    const [claimAfterHuman] = await db
      .select()
      .from(prospectClaims)
      .where(eq(prospectClaims.id, prospect.claimId));
    expect(claimAfterHuman?.previewViews).toBe(1);
    expect(claimAfterHuman?.status).toBe("PREVIEW_VIEWED");

    // 3. Real HTTP /api/claim/send-code & /api/claim/complete + 5-attempt OTP lockout
    const claimantEmail = `${uniqueTestId("httpclaimant")}@example.com`;
    const sendHttpRes = await postClaimSendCode(
      new Request(`${env.APP_URL}/api/claim/send-code`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: new URL(env.APP_URL).origin,
        },
        body: JSON.stringify({ token: prospect.claimToken, email: claimantEmail }),
      })
    );
    expect(sendHttpRes.status).toBe(200);

    // Exhaust 5 wrong attempts -> 6th returns 429 CODE_LOCKED
    for (let i = 0; i < 5; i++) {
      const wrongRes = await postClaimComplete(
        new Request(`${env.APP_URL}/api/claim/complete`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: new URL(env.APP_URL).origin,
          },
          body: JSON.stringify({
            token: prospect.claimToken,
            email: claimantEmail,
            code: "000000",
            name: "Claim HTTP Creator",
            password: "StrongPassword!2026",
          }),
        })
      );
      expect(wrongRes.status).toBe(400);
    }

    const lockedRes = await postClaimComplete(
      new Request(`${env.APP_URL}/api/claim/complete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: new URL(env.APP_URL).origin,
        },
        body: JSON.stringify({
          token: prospect.claimToken,
          email: claimantEmail,
          code: "000000",
          name: "Claim HTTP Creator",
          password: "StrongPassword!2026",
        }),
      })
    );
    expect(lockedRes.status).toBe(429);

    // Request fresh OTP code (invalidating locked code) and complete via real HTTP route
    let freshCode = "";
    await sendClaimVerificationCode({
      rawToken: prospect.claimToken,
      email: claimantEmail,
      clientIp: "198.51.100.77",
      skipRateLimit: true,
      db,
      onCodeGenerated: (c) => {
        freshCode = c;
      },
    });

    const completeHttpRes = await postClaimComplete(
      new Request(`${env.APP_URL}/api/claim/complete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: new URL(env.APP_URL).origin,
        },
        body: JSON.stringify({
          token: prospect.claimToken,
          email: claimantEmail,
          code: freshCode,
          name: "Claim HTTP Creator",
          password: "StrongPassword!2026",
        }),
      })
    );
    expect(completeHttpRes.status).toBe(200);
    expect(completeHttpRes.headers.get("set-cookie")).toBeTruthy();

    const [claimedUser] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, claimantEmail));
    if (claimedUser) createdUserIds.push(claimedUser.id);

    // 4. Lingering /p/[token] link redirects 302 to live public slug after claim
    const postClaimPreview = await getPreviewRoute(
      new Request(`${env.PUBLIC_URL}/p/${prospect.previewToken}`),
      { params: Promise.resolve({ token: prospect.previewToken }) }
    );
    expect(postClaimPreview.status).toBe(302);
    expect(postClaimPreview.headers.get("location")).toBe(
      `${env.PUBLIC_URL.replace(/\/$/, "")}/${slug}`
    );

    // 5. SQL outreach funnel computes Active (>50 views), cumulative previewViewed, and unfiltered batchTags
    await db.insert(analyticsHourlyRollups).values({
      profileId: prospect.profileId,
      bucketHour: new Date(),
      eventType: "VIEW",
      blockKey: "",
      pageMode: "FULL",
      referrerHost: "direct",
      count: env.PROSPECT_ACTIVE_VIEWS_THRESHOLD + 10,
    });

    const adminCaller = createCaller(
      await createTRPCContext({
        headers: new Headers(),
        skipRateLimit: true,
        userOverride: {
          id: adminUserId,
          email: adminEmail,
          name: "Admin",
          emailVerified: true,
          role: "ADMIN",
          timezone: "UTC",
          twoFactorEnabled: true,
        },
      })
    );

    const funnelRes = await adminCaller.admin.listProspects({ batchTag });
    expect(funnelRes.funnel.total).toBe(1);
    expect(funnelRes.funnel.previewViewed).toBe(1);
    expect(funnelRes.funnel.claimed).toBe(1);
    expect(funnelRes.funnel.active).toBe(1);
    expect(funnelRes.batchTags).toContain(batchTag);

    // 6. Paid workspace cannot redeem promo coupon & CSV export neutralizes formula injection
    const paidUser = await createTestUser("paidcoupon");
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "ACTIVE",
        plan: "PRO",
        accessExpiresAt: new Date(Date.now() + 30 * 86_400_000),
      })
      .where(eq(workspaces.id, paidUser.workspace.id));

    const [coupon] = await generateCouponBatch({
      adminId: adminUserId,
      count: 1,
      batchTag: '=HYPERLINK("https://evil.example","Click")',
      planGranted: "STARTER",
      durationDays: 90,
      db,
    });
    createdCouponIds.push(coupon.id);

    const safeCsv = formatCouponsCsv([coupon]);
    expect(safeCsv).toContain(`"'=HYPERLINK`);

    await expect(
      redeemCouponForWorkspace({
        code: coupon.code,
        workspaceId: paidUser.workspace.id,
        userId: paidUser.userId,
        clientIp: "198.51.100.88",
        skipRateLimit: true,
        db,
      })
    ).rejects.toMatchObject({ code: "ALREADY_PAID" });
  });
});
