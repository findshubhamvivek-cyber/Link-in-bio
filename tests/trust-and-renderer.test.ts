import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db";
import { blocks, linkScans, profiles, workspaces } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { closeRedis } from "@/lib/redis";
import { PUBLIC_BIO_INLINE_SCRIPT } from "@/lib/renderer/html";
import { renderBioResponseForSlug } from "@/lib/renderer/serve-bio";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { verifyTurnstileToken } from "@/lib/trust/turnstile";
import { isUnsafeVerdict, scanOutboundUrl } from "@/lib/trust/web-risk";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

describe("Phase 1: Trust Controls (Web Risk, Rate Limit, Turnstile) & Renderer v0", () => {
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    await cleanupUsersByIds(createdUserIds);
    await closeRedis();
    await closeDb();
  });

  it("caches Web Risk verdicts in link_scans and flags unsafe URLs", async () => {
    const db = getDb();
    const unsafeUrl = `https://phishing.example.test/${uniqueTestId("bad")}`;
    let fetchCalls = 0;

    const fakeFetcher: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response(
        JSON.stringify({ threat: { threatTypes: ["SOCIAL_ENGINEERING"] } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const first = await scanOutboundUrl(unsafeUrl, {
      apiKey: "test-web-risk-key",
      db,
      fetcher: fakeFetcher,
    });
    expect(first.verdict).toBe("SOCIAL_ENGINEERING");
    expect(isUnsafeVerdict(first.verdict)).toBe(true);
    expect(first.cached).toBe(false);
    expect(fetchCalls).toBe(1);

    // Second scan hits Postgres cache without calling external API
    const second = await scanOutboundUrl(unsafeUrl, {
      apiKey: "test-web-risk-key",
      db,
      fetcher: fakeFetcher,
    });
    expect(second.cached).toBe(true);
    expect(second.verdict).toBe("SOCIAL_ENGINEERING");
    expect(fetchCalls).toBe(1);

    await db.delete(linkScans).where(eq(linkScans.urlHash, first.urlHash));
  });

  it("enforces Redis rate limits and verifies Turnstile responses", async () => {
    const id = uniqueTestId("rl-ip");
    const r1 = await checkRateLimit({ namespace: "test", identifier: id, limit: 2, windowSeconds: 30 });
    const r2 = await checkRateLimit({ namespace: "test", identifier: id, limit: 2, windowSeconds: 30 });
    const r3 = await checkRateLimit({ namespace: "test", identifier: id, limit: 2, windowSeconds: 30 });

    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);
    expect(r3.remaining).toBe(0);

    const validTurnstile = await verifyTurnstileToken({
      token: "valid-token",
      secretKey: "test-secret",
      fetcher: async () => new Response(JSON.stringify({ success: true }), { status: 200 }),
    });
    expect(validTurnstile.success).toBe(true);

    const invalidTurnstile = await verifyTurnstileToken({
      token: "",
      secretKey: "test-secret",
    });
    expect(invalidTurnstile.success).toBe(false);
  });

  it("renders plain HTML (<10 KB JS, zero cookies, Cache-Tag) and enforces access gates (Full, Lite, Prospect 404, Suspended 451)", async () => {
    const db = getDb();
    const auth = getAuth();
    const email = `${uniqueTestId("render")}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { name: "Maya Studio", email, password: "StrongPassword!2026" },
    });
    createdUserIds.push(signUp.user.id);

    const caller = createCaller(
      await createTRPCContext({
        headers: new Headers(),
        skipRateLimit: true,
        userOverride: {
          id: signUp.user.id,
          email,
          name: "Maya Studio",
          emailVerified: true,
          role: "USER",
          timezone: "UTC",
          twoFactorEnabled: false,
        },
      })
    );

    const slug = uniqueTestId("maya");
    const profile = await caller.profile.create({
      slug,
      displayName: "Maya Studio",
      bio: "Design notes & links",
    });

    // Add 6 links, 1 socials block, and 1 text block
    for (let i = 1; i <= 6; i++) {
      await db.insert(blocks).values({
        profileId: profile.id,
        type: "LINK",
        layout: "button",
        title: `Link ${i}`,
        url: `https://example.com/${i}`,
        orderKey: String(i).padStart(6, "0"),
        data: { v: 1, openInNewTab: true },
      });
    }
    await db.insert(blocks).values([
      {
        profileId: profile.id,
        type: "SOCIALS",
        layout: "pills",
        title: "Socials",
        orderKey: "000007",
        data: { v: 1, items: [{ platform: "instagram", url: "https://instagram.com/maya" }] },
      },
      {
        profileId: profile.id,
        type: "TEXT",
        layout: "card",
        title: "About",
        orderKey: "000008",
        data: { v: 1, body: "Weekly essays on visual craft.", align: "left" },
      },
    ]);

    // 1. Full mode
    expect(Buffer.byteLength(PUBLIC_BIO_INLINE_SCRIPT, "utf-8")).toBeLessThan(10_240);
    const fullRes = await renderBioResponseForSlug(slug, { db });
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("Set-Cookie")).toBeNull();
    expect(fullRes.headers.get("Cache-Tag")).toContain(`p-${profile.id}`);
    expect(fullRes.headers.get("Cache-Control")).toContain("s-maxage=86400");
    const fullHtml = await fullRes.text();
    expect(fullHtml).toContain("Link 6");
    expect(fullHtml).toContain("Weekly essays on visual craft.");
    expect(fullHtml).not.toContain("data-ll-lite-badge");

    // 2. Expired -> Lite mode (max 5 links + Made with Linklease badge, text hidden)
    const past = new Date(Date.now() - 86_400_000);
    await db
      .update(workspaces)
      .set({ accessExpiresAt: past, graceEndsAt: null, subscriptionStatus: "LITE" })
      .where(eq(workspaces.ownerId, signUp.user.id));

    const liteRes = await renderBioResponseForSlug(slug, { db });
    expect(liteRes.status).toBe(200);
    const liteHtml = await liteRes.text();
    expect(liteHtml).toContain("Link 5");
    expect(liteHtml).not.toContain("Link 6");
    expect(liteHtml).not.toContain("Weekly essays on visual craft.");
    expect(liteHtml).toContain("Made with Linklease");

    // 3. Prospect workspace -> 404 on public slug
    await db
      .update(workspaces)
      .set({ subscriptionStatus: "PROSPECT" })
      .where(eq(workspaces.ownerId, signUp.user.id));

    const prospectRes = await renderBioResponseForSlug(slug, { db });
    expect(prospectRes.status).toBe(404);

    // 4. Suspended profile -> 451 unavailable page
    await db
      .update(profiles)
      .set({ isSuspended: true })
      .where(eq(profiles.id, profile.id));

    const suspendedRes = await renderBioResponseForSlug(slug, { db });
    expect(suspendedRes.status).toBe(451);
    expect(await suspendedRes.text()).toContain("This page is unavailable");
  });
});
