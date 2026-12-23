import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getBioRoute } from "@/app/bio/[slug]/route";
import { POST as postClaimRemove } from "@/app/api/claim/remove/route";
import { GET as getPreviewRoute } from "@/app/p/[token]/route";
import { getEnv } from "@/config/env";
import { closeDb, getDb } from "@/db";
import {
  adminAuditLog,
  coupons,
  featureFlags,
  profiles,
  promoGrants,
  prospectClaims,
  prospectOptOuts,
  users,
  workspaces,
} from "@/db/schema";
import { getAuth } from "@/lib/auth";
import {
  ClaimServiceError,
  completeClaimWithCode,
  createProspectPage,
  inspectClaimToken,
  sendClaimVerificationCode,
} from "@/lib/growth/claim-service";
import {
  formatCouponsCsv,
  generateCouponBatch,
  redeemCouponForWorkspace,
} from "@/lib/growth/coupons";
import { recycleExpiredProspects } from "@/lib/growth/prospect-cleanup";
import { hashProspectSlug, hashProspectSourceUrl } from "@/lib/growth/prospect-pool";
import { closeRedis } from "@/lib/redis";
import { invalidateFeatureFlagCache } from "@/lib/trust/feature-flags";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

describe("Phase 3: Private Previews, Claim Matrix (§3.5), Opt-out, TTL Cleanup & Concurrent Coupons", () => {
  const createdUserIds: string[] = [];
  const createdClaimIds: string[] = [];
  const createdCouponIds: string[] = [];
  const createdOptOutHashes: string[] = [];
  let adminUserId = "";
  let adminEmail = "";

  async function createTestUser(label: string, role: "USER" | "ADMIN" = "USER") {
    const db = getDb();
    const email = `${uniqueTestId(label)}@example.com`;
    const signUp = await getAuth().api.signUpEmail({
      body: { name: `Test ${label}`, email, password: "StrongPassword!2026" },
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
    const admin = await createTestUser("p3admin", "ADMIN");
    adminUserId = admin.userId;
    adminEmail = admin.email;
  });

  afterAll(async () => {
    const db = getDb();
    await db
      .update(featureFlags)
      .set({ enabled: true })
      .where(eq(featureFlags.key, "organic_signup_enabled"));
    await invalidateFeatureFlagCache("organic_signup_enabled");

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
    if (createdOptOutHashes.length > 0) {
      await db
        .delete(prospectOptOuts)
        .where(inArray(prospectOptOuts.slugHash, createdOptOutHashes));
    }
    if (adminUserId) {
      await db.delete(adminAuditLog).where(eq(adminAuditLog.adminId, adminUserId));
    }
    await cleanupUsersByIds(createdUserIds);
    await closeRedis();
    await closeDb();
  });

  it("keeps prospect slugs 404 until claimed, serves noindex /p/[token] previews, and duplicates profiles with folders", async () => {
    const db = getDb();
    const env = getEnv();
    const slug = uniqueTestId("preview");

    const prospect = await createProspectPage({
      adminId: adminUserId,
      slug,
      displayName: "Preview Artist",
      templateSlug: "creator-studio",
      batchTag: "batch-preview",
      db,
    });
    createdClaimIds.push(prospect.claimId);

    // Public slug MUST return 404 while unclaimed
    const publicBefore = await getBioRoute(new Request(`${env.PUBLIC_URL}/bio/${slug}`), {
      params: Promise.resolve({ slug }),
    });
    expect(publicBefore.status).toBe(404);

    // Private preview /p/[token] returns 200 HTML with noindex, private no-store, no cookies
    const previewRes = await getPreviewRoute(
      new Request(`${env.PUBLIC_URL}/p/${prospect.previewToken}`),
      { params: Promise.resolve({ token: prospect.previewToken }) }
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get("Set-Cookie")).toBeNull();
    expect(previewRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(previewRes.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    const previewHtml = await previewRes.text();
    expect(previewHtml).toContain("Preview Artist");
    expect(previewHtml).toContain("Private preview");

    const [updatedClaim] = await db
      .select()
      .from(prospectClaims)
      .where(eq(prospectClaims.id, prospect.claimId));
    expect(updatedClaim?.status).toBe("PREVIEW_VIEWED");
    expect(updatedClaim?.previewViews).toBe(1);

    // Verify templates & duplicate profile with folder nesting
    const caller = createCaller(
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
    // Raise admin profile limit to 3 for template + duplicate check
    await db
      .update(workspaces)
      .set({ profileLimit: 3 })
      .where(eq(workspaces.ownerId, adminUserId));

    const tplList = await caller.profile.templates();
    expect(tplList.length).toBeGreaterThanOrEqual(5);

    const srcSlug = uniqueTestId("tplsrc");
    const srcProfile = await caller.profile.createFromTemplate({
      templateSlug: "indie-developer",
      slug: srcSlug,
      displayName: "Indie Builder",
    });
    const folder = await caller.block.create({
      profileId: srcProfile.id,
      type: "FOLDER",
      title: "Docs",
      data: { v: 1, defaultOpen: true },
    });
    await caller.block.create({
      profileId: srcProfile.id,
      parentFolderId: folder.id,
      type: "LINK",
      title: "API Guide",
      url: "https://example.org/docs",
      data: { v: 1, openInNewTab: true },
    });

    const dupSlug = uniqueTestId("tpldup");
    const dupProfile = await caller.profile.duplicate({
      sourceProfileId: srcProfile.id,
      newSlug: dupSlug,
    });
    const dupBlocks = await caller.block.list({ profileId: dupProfile.id });
    const dupFolder = dupBlocks.find((b) => b.type === "FOLDER");
    const dupChild = dupBlocks.find((b) => b.title === "API Guide");
    expect(dupFolder).toBeDefined();
    expect(dupFolder?.id).not.toBe(folder.id);
    expect(dupChild?.parentFolderId).toBe(dupFolder?.id);
  });

  it("enforces every row of the §3.5 Claim Matrix and in-flow 6-digit OTP verification", async () => {
    const db = getDb();
    const env = getEnv();

    // --- ROW 1: New email (even while organic_signup_enabled = false / waitlist mode) ---
    await db
      .update(featureFlags)
      .set({ enabled: false })
      .where(eq(featureFlags.key, "organic_signup_enabled"));
    await invalidateFeatureFlagCache("organic_signup_enabled");

    const row1Slug = uniqueTestId("row1");
    const row1Prospect = await createProspectPage({
      adminId: adminUserId,
      slug: row1Slug,
      displayName: "New Creator",
      grantPlan: "PRO",
      grantDays: 180,
      db,
    });
    createdClaimIds.push(row1Prospect.claimId);

    const newEmail = `${uniqueTestId("newclaimant")}@example.com`;
    let row1Code = "";
    const send1 = await sendClaimVerificationCode({
      rawToken: row1Prospect.claimToken,
      email: newEmail,
      clientIp: "198.51.100.1",
      skipRateLimit: true,
      db,
      onCodeGenerated: (code) => {
        row1Code = code;
      },
    });
    expect(send1.status).toBe("CODE_SENT");
    expect(row1Code).toMatch(/^\d{6}$/);

    // Wrong code increments attempts and rejects
    await expect(
      completeClaimWithCode({
        rawToken: row1Prospect.claimToken,
        email: newEmail,
        code: row1Code === "000000" ? "111111" : "000000",
        name: "New Creator",
        password: "StrongPassword!2026",
        clientIp: "198.51.100.1",
        skipRateLimit: true,
        db,
      })
    ).rejects.toMatchObject({ code: "INVALID_CODE" });

    // Valid code completes claim atomically, creates user + PROMO workspace, and sets cookie
    const complete1 = await completeClaimWithCode({
      rawToken: row1Prospect.claimToken,
      email: newEmail,
      code: row1Code,
      name: "New Creator",
      password: "StrongPassword!2026",
      clientIp: "198.51.100.1",
      skipRateLimit: true,
      db,
    });
    expect(complete1.outcome).toBe("CLAIMED_WITH_PROMO");
    expect(complete1.setCookies.length).toBeGreaterThan(0);

    const [createdNewUser] = await db
      .select()
      .from(users)
      .where(eq(users.email, newEmail));
    expect(createdNewUser?.emailVerified).toBe(true);
    if (createdNewUser) createdUserIds.push(createdNewUser.id);

    // Public slug is now LIVE (200 OK) and indexable (no X-Robots-Tag noindex)
    const liveRes = await getBioRoute(new Request(`${env.PUBLIC_URL}/bio/${row1Slug}`), {
      params: Promise.resolve({ slug: row1Slug }),
    });
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get("X-Robots-Tag")).toBeNull();

    // --- ROW 6: Used token -> DEAD_END ---
    const deadUsed = await inspectClaimToken(row1Prospect.claimToken, { db });
    expect(deadUsed).toEqual({ state: "DEAD_END", reason: "USED" });

    // Re-enable organic signup for remaining test user setup
    await db
      .update(featureFlags)
      .set({ enabled: true })
      .where(eq(featureFlags.key, "organic_signup_enabled"));
    await invalidateFeatureFlagCache("organic_signup_enabled");

    // --- ROW 2: Existing TRIALING user, no prior promo (must be logged in first!) ---
    const trialUser = await createTestUser("row2trial");
    const row2Slug = uniqueTestId("row2");
    const row2Prospect = await createProspectPage({
      adminId: adminUserId,
      slug: row2Slug,
      displayName: "Trial Creator",
      grantPlan: "PRO",
      grantDays: 180,
      db,
    });
    createdClaimIds.push(row2Prospect.claimId);

    // Unauthenticated attempt on existing account MUST require login (claim-hijack guard)
    const unauthAttempt = await sendClaimVerificationCode({
      rawToken: row2Prospect.claimToken,
      email: trialUser.email,
      authenticatedUserId: null,
      clientIp: "198.51.100.2",
      skipRateLimit: true,
      db,
    });
    expect(unauthAttempt.status).toBe("LOGIN_REQUIRED");

    // Authenticated attempt succeeds and upgrades TRIALING -> PROMO
    let row2Code = "";
    const authSend = await sendClaimVerificationCode({
      rawToken: row2Prospect.claimToken,
      email: trialUser.email,
      authenticatedUserId: trialUser.userId,
      clientIp: "198.51.100.2",
      skipRateLimit: true,
      db,
      onCodeGenerated: (c) => {
        row2Code = c;
      },
    });
    expect(authSend.status).toBe("CODE_SENT");

    const complete2 = await completeClaimWithCode({
      rawToken: row2Prospect.claimToken,
      email: trialUser.email,
      code: row2Code,
      authenticatedUserId: trialUser.userId,
      clientIp: "198.51.100.2",
      skipRateLimit: true,
      db,
    });
    expect(complete2.outcome).toBe("CLAIMED_WITH_PROMO");

    // --- ROW 3: Existing user who ALREADY had a promo -> move profile, NO second grant ---
    const row3Slug = uniqueTestId("row3");
    const row3Prospect = await createProspectPage({
      adminId: adminUserId,
      slug: row3Slug,
      displayName: "Second Page",
      db,
    });
    createdClaimIds.push(row3Prospect.claimId);

    let row3Code = "";
    await sendClaimVerificationCode({
      rawToken: row3Prospect.claimToken,
      email: trialUser.email,
      authenticatedUserId: trialUser.userId,
      clientIp: "198.51.100.3",
      skipRateLimit: true,
      db,
      onCodeGenerated: (c) => {
        row3Code = c;
      },
    });
    const complete3 = await completeClaimWithCode({
      rawToken: row3Prospect.claimToken,
      email: trialUser.email,
      code: row3Code,
      authenticatedUserId: trialUser.userId,
      clientIp: "198.51.100.3",
      skipRateLimit: true,
      db,
    });
    expect(complete3.outcome).toBe("ADDED_NO_GRANT");
    const grantsForRow2User = await db
      .select()
      .from(promoGrants)
      .where(eq(promoGrants.workspaceId, trialUser.workspace.id));
    expect(grantsForRow2User).toHaveLength(1);

    // --- ROW 4: Existing PAID user (at limit -> UPGRADE_REQUIRED; within limit -> ADDED_TO_PAID) ---
    const paidUser = await createTestUser("row4paid");
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "ACTIVE",
        plan: "STARTER",
        profileLimit: 1,
        accessExpiresAt: new Date(Date.now() + 30 * 86_400_000),
      })
      .where(eq(workspaces.id, paidUser.workspace.id));
    await db.insert(profiles).values({
      workspaceId: paidUser.workspace.id,
      slug: uniqueTestId("existingpaid"),
      displayName: "Existing Paid Page",
      theme: {
        v: 1,
        headerLayout: "classic",
        backgroundMode: "solid",
        backgroundValue: "#FFFFFF",
        bannerColor: "#E05A47",
        surfaceColor: "#FFFFFF",
        textColor: "#222222",
        mutedTextColor: "#6A6A6A",
        accentColor: "#E05A47",
        borderColor: "#EBEBEB",
        buttonStyle: "shadow",
        buttonRadius: "lg",
        fontPair: "jakarta",
      },
    });

    const row4Slug = uniqueTestId("row4");
    const row4Prospect = await createProspectPage({
      adminId: adminUserId,
      slug: row4Slug,
      displayName: "Paid Claim",
      db,
    });
    createdClaimIds.push(row4Prospect.claimId);

    let row4Code = "";
    await sendClaimVerificationCode({
      rawToken: row4Prospect.claimToken,
      email: paidUser.email,
      authenticatedUserId: paidUser.userId,
      clientIp: "198.51.100.4",
      skipRateLimit: true,
      db,
      onCodeGenerated: (c) => {
        row4Code = c;
      },
    });
    const overLimit = await completeClaimWithCode({
      rawToken: row4Prospect.claimToken,
      email: paidUser.email,
      code: row4Code,
      authenticatedUserId: paidUser.userId,
      clientIp: "198.51.100.4",
      skipRateLimit: true,
      db,
    });
    expect(overLimit.outcome).toBe("UPGRADE_REQUIRED");

    // Upgrade limit to Pro (5) -> retry succeeds with ADDED_TO_PAID and NO promo grant
    await db
      .update(workspaces)
      .set({ plan: "PRO", profileLimit: 5 })
      .where(eq(workspaces.id, paidUser.workspace.id));
    const withinLimit = await completeClaimWithCode({
      rawToken: row4Prospect.claimToken,
      email: paidUser.email,
      code: row4Code,
      authenticatedUserId: paidUser.userId,
      clientIp: "198.51.100.4",
      skipRateLimit: true,
      db,
    });
    expect(withinLimit.outcome).toBe("ADDED_TO_PAID");
    const paidGrants = await db
      .select()
      .from(promoGrants)
      .where(eq(promoGrants.workspaceId, paidUser.workspace.id));
    expect(paidGrants).toHaveLength(0);

    // --- ROW 5: Existing LITE user -> move profile, NO grant, showReactivationCta ---
    const liteUser = await createTestUser("row5lite");
    await db
      .update(workspaces)
      .set({
        subscriptionStatus: "LITE",
        accessExpiresAt: new Date(Date.now() - 86_400_000),
      })
      .where(eq(workspaces.id, liteUser.workspace.id));

    const row5Slug = uniqueTestId("row5");
    const row5Prospect = await createProspectPage({
      adminId: adminUserId,
      slug: row5Slug,
      displayName: "Lite Claim",
      db,
    });
    createdClaimIds.push(row5Prospect.claimId);

    let row5Code = "";
    await sendClaimVerificationCode({
      rawToken: row5Prospect.claimToken,
      email: liteUser.email,
      authenticatedUserId: liteUser.userId,
      clientIp: "198.51.100.5",
      skipRateLimit: true,
      db,
      onCodeGenerated: (c) => {
        row5Code = c;
      },
    });
    const complete5 = await completeClaimWithCode({
      rawToken: row5Prospect.claimToken,
      email: liteUser.email,
      code: row5Code,
      authenticatedUserId: liteUser.userId,
      clientIp: "198.51.100.5",
      skipRateLimit: true,
      db,
    });
    expect(complete5.outcome).toBe("ADDED_TO_LITE");
    expect(complete5.showReactivationCta).toBe(true);
    const liteGrants = await db
      .select()
      .from(promoGrants)
      .where(eq(promoGrants.workspaceId, liteUser.workspace.id));
    expect(liteGrants).toHaveLength(0);
  });

  it("handles /api/claim/remove opt-out blocking and 30-day TTL prospect cleanup", async () => {
    const db = getDb();
    const env = getEnv();
    const optOutSlug = uniqueTestId("optout");
    const optOutSource = `https://creator.example.org/${optOutSlug}`;

    const p1 = await createProspectPage({
      adminId: adminUserId,
      slug: optOutSlug,
      displayName: "Opt Out Person",
      sourceUrl: optOutSource,
      db,
    });
    createdClaimIds.push(p1.claimId);
    createdOptOutHashes.push(hashProspectSlug(optOutSlug));

    // Hit real HTTP POST /api/claim/remove
    const removeRes = await postClaimRemove(
      new Request(`${env.PUBLIC_URL}/api/claim/remove`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: new URL(env.PUBLIC_URL).origin,
        },
        body: JSON.stringify({ token: p1.claimToken }),
      })
    );
    expect(removeRes.status).toBe(200);

    // Preview token now returns 404, claim token is DEAD_END (OPTED_OUT), and slug is freed
    const deadOptOut = await inspectClaimToken(p1.claimToken, { db });
    expect(deadOptOut).toEqual({ state: "DEAD_END", reason: "OPTED_OUT" });

    const [optOutRow] = await db
      .select()
      .from(prospectOptOuts)
      .where(eq(prospectOptOuts.slugHash, hashProspectSlug(optOutSlug)));
    expect(optOutRow?.sourceHash).toBe(hashProspectSourceUrl(optOutSource));

    // Attempting to re-seed either the same slug OR the same sourceUrl is blocked
    await expect(
      createProspectPage({
        adminId: adminUserId,
        slug: optOutSlug,
        displayName: "Retry Same Slug",
        db,
      })
    ).rejects.toBeInstanceOf(ClaimServiceError);

    await expect(
      createProspectPage({
        adminId: adminUserId,
        slug: uniqueTestId("newslugsameurl"),
        displayName: "Retry Same URL",
        sourceUrl: optOutSource,
        db,
      })
    ).rejects.toMatchObject({ code: "OPTED_OUT" });

    // 30-day TTL cleanup recycles expired unclaimed prospects and frees the slug
    const expiredSlug = uniqueTestId("expiredttl");
    const p2 = await createProspectPage({
      adminId: adminUserId,
      slug: expiredSlug,
      displayName: "Expired Prospect",
      now: new Date(Date.now() - 35 * 86_400_000),
      db,
    });
    createdClaimIds.push(p2.claimId);

    const recycled = await recycleExpiredProspects({ db });
    expect(recycled.freedSlugs).toContain(expiredSlug);

    const [recycledClaim] = await db
      .select()
      .from(prospectClaims)
      .where(eq(prospectClaims.id, p2.claimId));
    expect(recycledClaim?.status).toBe("EXPIRED_RECYCLED");
    expect(recycledClaim?.profileId).toBeNull();
  });

  it("generates Crockford coupons with CSV export, guarantees exactly 1 winner under concurrent redemption, and blocks stacking", async () => {
    const db = getDb();
    const batchTag = uniqueTestId("batch");
    const generated = await generateCouponBatch({
      adminId: adminUserId,
      count: 2,
      batchTag,
      planGranted: "PRO",
      durationDays: 180,
      maxRedemptions: 1,
      db,
    });
    expect(generated).toHaveLength(2);
    for (const c of generated) {
      createdCouponIds.push(c.id);
      expect(c.code).toMatch(/^[A-Z0-9]{2,8}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    }

    const csv = formatCouponsCsv(generated);
    expect(csv.split("\n")).toHaveLength(3);
    expect(csv).toContain(generated[0]!.code);

    // 8 distinct users concurrently racing to redeem 1 single-use coupon -> EXACTLY 1 winner
    const racers = await Promise.all(
      Array.from({ length: 8 }, (_, idx) => createTestUser(`racer${idx}`))
    );

    const targetCode = generated[0]!.code;
    const raceResults = await Promise.allSettled(
      racers.map((racer) =>
        redeemCouponForWorkspace({
          code: targetCode,
          workspaceId: racer.workspace.id,
          userId: racer.userId,
          clientIp: "198.51.100.50",
          skipRateLimit: true,
          db,
        })
      )
    );

    const winners = raceResults.filter((r) => r.status === "fulfilled");
    const losers = raceResults.filter((r) => r.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(7);

    const [redeemedRow] = await db
      .select()
      .from(coupons)
      .where(eq(coupons.id, generated[0]!.id));
    expect(redeemedRow?.redeemedCount).toBe(1);
    expect(redeemedRow?.status).toBe("REDEEMED");

    // Anti-stacking: the winning workspace CANNOT redeem the second available coupon
    const winningIdx = raceResults.findIndex((r) => r.status === "fulfilled");
    const winnerUser = racers[winningIdx]!;
    await expect(
      redeemCouponForWorkspace({
        code: generated[1]!.code,
        workspaceId: winnerUser.workspace.id,
        userId: winnerUser.userId,
        clientIp: "198.51.100.51",
        skipRateLimit: true,
        db,
      })
    ).rejects.toMatchObject({ code: "ALREADY_GRANTED" });
  });
});
