import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getBioRoute } from "@/app/bio/[slug]/route";
import { getEnv } from "@/config/env";
import { closeDb } from "@/db";
import { getAuth } from "@/lib/auth";
import {
  buildProfileCacheTags,
  flushDirtyCacheTags,
  markProfileDirty,
} from "@/lib/cache/purge-batcher";
import { closeRedis, getQueueRedis } from "@/lib/redis";
import { getAllowedFrameOrigins, parseAllowedMediaUrl } from "@/lib/renderer/embeds";
import { PUBLIC_BIO_INLINE_SCRIPT } from "@/lib/renderer/html";
import { getThemePresets } from "@/lib/renderer/presets";
import { customStylesSchema, migrateTheme, themeSchemaV1 } from "@/lib/schemas/bio";
import { proxy } from "@/proxy";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

describe("Phase 2: Theme Engine, 6 Block Types, Reordering, RSC Bypass & Cloudflare Purge Batcher", () => {
  const createdUserIds: string[] = [];
  const tempRedisKeys: string[] = [];

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    const redis = getQueueRedis();
    for (const key of tempRedisKeys) {
      await redis.del(key);
    }
    await cleanupUsersByIds(createdUserIds);
    await closeRedis();
    await closeDb();
  });

  it("validates all curated presets and rejects unsafe CSS injections in themes and customStyles", () => {
    const presets = getThemePresets();
    expect(presets.length).toBeGreaterThanOrEqual(6);
    for (const preset of presets) {
      expect(() => themeSchemaV1.parse(preset.theme)).not.toThrow();
    }

    // Legacy unversioned object migrates cleanly to v:1
    const migrated = migrateTheme({
      headerLayout: "banner",
      backgroundMode: "solid",
      backgroundValue: "#FAF9F6",
      buttonStyle: "outline",
    });
    expect(migrated.v).toBe(1);
    expect(migrated.headerLayout).toBe("banner");
    expect(migrated.backgroundValue).toBe("#FAF9F6");

    // Unsafe CSS payloads fall back safely to default theme
    const injected = migrateTheme({
      v: 1,
      backgroundMode: "gradient",
      backgroundValue: "linear-gradient(red, blue); } body { display: none",
    });
    expect(injected.backgroundMode).toBe("solid");
    expect(injected.backgroundValue).toMatch(/^#[0-9a-fA-F]{6}$/);

    // customStyles strictly rejects raw CSS keys
    const rawCssAttempt = customStylesSchema.safeParse({
      backgroundColor: "#FFFFFF",
      position: "fixed",
    });
    expect(rawCssAttempt.success).toBe(false);
  });

  it("canonicalizes allow-listed media embeds and blocks arbitrary origins", () => {
    const yt = parseAllowedMediaUrl("https://youtu.be/dQw4w9WgXcQ?si=test");
    expect(yt.provider).toBe("youtube");
    expect(yt.embedUrl).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");

    const spotify = parseAllowedMediaUrl(
      "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=abc"
    );
    expect(spotify.provider).toBe("spotify");
    expect(spotify.embedUrl).toBe(
      "https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT"
    );
    expect(spotify.aspectRatio).toBe("compact");

    const vimeo = parseAllowedMediaUrl("https://vimeo.com/76979871");
    expect(vimeo.provider).toBe("vimeo");
    expect(vimeo.embedUrl).toBe("https://player.vimeo.com/video/76979871");

    expect(() => parseAllowedMediaUrl("https://evil.example.com/embed/123")).toThrow();
    expect(() => parseAllowedMediaUrl("javascript:alert(1)")).toThrow();
  });

  it("supports all 6 block types, grid grouping, folder nesting, reordering, and dynamic CSP on /bio/[slug]", async () => {
    const auth = getAuth();
    const email = `${uniqueTestId("p2blocks")}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { name: "Studio Author", email, password: "StrongPassword!2026" },
    });
    createdUserIds.push(signUp.user.id);

    const caller = createCaller(
      await createTRPCContext({
        headers: new Headers(),
        skipRateLimit: true,
        userOverride: {
          id: signUp.user.id,
          email,
          name: "Studio Author",
          emailVerified: true,
          role: "USER",
          timezone: "UTC",
          twoFactorEnabled: false,
        },
      })
    );

    const slug = uniqueTestId("studio");
    const profile = await caller.profile.create({
      slug,
      displayName: "Studio Author",
      bio: "Design systems and notes",
    });

    // Apply a banner preset theme
    const bannerPreset = getThemePresets().find((p) => p.theme.headerLayout === "banner");
    expect(bannerPreset).toBeDefined();
    await caller.profile.update({
      profileId: profile.id,
      theme: bannerPreset!.theme,
    });

    // Create all 6 block types + consecutive grid_2 cards + nested folder child
    const link1 = await caller.block.create({
      profileId: profile.id,
      type: "LINK",
      layout: "grid_2",
      title: "Portfolio",
      url: "https://example.com/portfolio",
      data: { v: 1, subtitle: "Selected work", badge: "New", openInNewTab: true },
      customStyles: { borderColor: "#2D5A7B", radius: "lg" },
    });
    const link2 = await caller.block.create({
      profileId: profile.id,
      type: "LINK",
      layout: "grid_2",
      title: "Templates",
      url: "https://example.com/templates",
      data: { v: 1, openInNewTab: true },
    });
    await caller.block.create({
      profileId: profile.id,
      type: "SOCIALS",
      title: "Socials",
      data: {
        v: 1,
        items: [
          { platform: "github", url: "https://github.com/example" },
          { platform: "email", url: "mailto:hello@example.com" },
        ],
      },
    });
    await caller.block.create({
      profileId: profile.id,
      type: "DIVIDER",
      title: "Featured",
      data: { v: 1, style: "line", label: "Featured" },
    });
    await caller.block.create({
      profileId: profile.id,
      type: "TEXT",
      title: "About",
      data: { v: 1, body: "Weekly craft notes.", align: "center" },
    });
    const mediaBlock = await caller.block.create({
      profileId: profile.id,
      type: "MEDIA",
      title: "Launch Walkthrough",
      data: { v: 1, sourceUrl: "https://youtu.be/dQw4w9WgXcQ" },
    });

    // Disallowed media domain is rejected at tRPC boundary
    await expect(
      caller.block.create({
        profileId: profile.id,
        type: "MEDIA",
        title: "Untrusted",
        data: { v: 1, sourceUrl: "https://untrusted.example.com/frame" },
      })
    ).rejects.toThrow();

    const folder = await caller.block.create({
      profileId: profile.id,
      type: "FOLDER",
      title: "Resources",
      data: { v: 1, defaultOpen: true, description: "Handy links" },
    });

    // Folder-in-folder must be rejected
    await expect(
      caller.block.create({
        profileId: profile.id,
        parentFolderId: folder.id,
        type: "FOLDER",
        title: "Nested Folder",
        data: { v: 1, defaultOpen: false },
      })
    ).rejects.toThrow();

    await caller.block.create({
      profileId: profile.id,
      parentFolderId: folder.id,
      type: "LINK",
      layout: "button",
      title: "Design Checklist",
      url: "https://example.com/checklist",
      data: { v: 1, openInNewTab: true },
    });

    // Reorder: put link2 before link1
    await caller.block.reorder({
      profileId: profile.id,
      parentFolderId: null,
      orderedBlockIds: [link2.id, link1.id],
    });
    const reordered = await caller.block.list({ profileId: profile.id });
    const topTwo = reordered.filter((b) => b.id === link1.id || b.id === link2.id);
    expect(topTwo[0]?.id).toBe(link2.id);
    expect(topTwo[1]?.id).toBe(link1.id);

    // Hit real HTTP GET /bio/[slug] route handler
    const env = getEnv();
    const res = await getBioRoute(new Request(`${env.PUBLIC_URL}/bio/${slug}`), {
      params: Promise.resolve({ slug }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).toBeNull();
    const cspWithMedia = res.headers.get("Content-Security-Policy") ?? "";
    for (const origin of getAllowedFrameOrigins()) {
      expect(cspWithMedia).toContain(origin);
    }

    const html = await res.text();
    expect(Buffer.byteLength(html, "utf-8")).toBeLessThan(30_720);
    expect(Buffer.byteLength(PUBLIC_BIO_INLINE_SCRIPT, "utf-8")).toBeLessThan(10_240);
    expect(html).toContain("ll-header-banner");
    expect(html).toContain("ll-link-grid-2");
    expect(html).toContain("ll-divider-line");
    expect(html).toContain('<details class="ll-folder" open>');
    expect(html).toContain("Design Checklist");
    expect(html).toContain("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(html).toContain("sandbox=");
    expect(html.indexOf("Templates")).toBeLessThan(html.indexOf("Portfolio"));

    // Delete MEDIA block -> CSP tightens back to frame-src 'none'
    await caller.block.delete({ blockId: mediaBlock.id });
    const resNoMedia = await getBioRoute(new Request(`${env.PUBLIC_URL}/bio/${slug}`), {
      params: Promise.resolve({ slug }),
    });
    expect(resNoMedia.headers.get("Content-Security-Policy")).toContain("frame-src 'none'");
  });

  it("bypasses public caching on RSC header or _rsc query param in both proxy.ts and /bio/[slug]", async () => {
    const auth = getAuth();
    const env = getEnv();
    const email = `${uniqueTestId("p2rsc")}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { name: "RSC Check", email, password: "StrongPassword!2026" },
    });
    createdUserIds.push(signUp.user.id);

    const caller = createCaller(
      await createTRPCContext({
        headers: new Headers(),
        skipRateLimit: true,
        userOverride: {
          id: signUp.user.id,
          email,
          name: "RSC Check",
          emailVerified: true,
          role: "USER",
          timezone: "UTC",
          twoFactorEnabled: false,
        },
      })
    );

    const slug = uniqueTestId("rsccheck");
    const profile = await caller.profile.create({
      slug,
      displayName: "RSC Check",
      bio: "",
    });

    // 1. Proxy level defense-in-depth
    const proxyRscHeaderRes = proxy(
      new NextRequest(`https://${env.PUBLIC_HOST}/${slug}`, {
        headers: { host: env.PUBLIC_HOST, rsc: "1" },
      })
    );
    expect(proxyRscHeaderRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(proxyRscHeaderRes.headers.get("X-RSC-Bypass")).toBe("1");

    const proxyRscQueryRes = proxy(
      new NextRequest(`https://${env.PUBLIC_HOST}/${slug}?_rsc=xyz`, {
        headers: { host: env.PUBLIC_HOST },
      })
    );
    expect(proxyRscQueryRes.headers.get("Cache-Control")).toBe("private, no-store");

    // 2. Real /bio/[slug] route handler
    const normalRes = await getBioRoute(new Request(`${env.PUBLIC_URL}/bio/${slug}`), {
      params: Promise.resolve({ slug }),
    });
    expect(normalRes.headers.get("Cache-Control")).toContain(
      `s-maxage=${env.PUBLIC_CACHE_MAX_AGE_SECONDS}`
    );
    expect(normalRes.headers.get("Cache-Tag")).toBe(`p-${profile.id}, s-${slug}`);
    expect(normalRes.headers.get("X-RSC-Bypass")).toBeNull();

    const rscHeaderRes = await getBioRoute(
      new Request(`${env.PUBLIC_URL}/bio/${slug}`, { headers: { RSC: "1" } }),
      { params: Promise.resolve({ slug }) }
    );
    expect(rscHeaderRes.status).toBe(200);
    expect(rscHeaderRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(rscHeaderRes.headers.get("X-RSC-Bypass")).toBe("1");

    const rscQueryRes = await getBioRoute(
      new Request(`${env.PUBLIC_URL}/bio/${slug}?_rsc=12345`),
      { params: Promise.resolve({ slug }) }
    );
    expect(rscQueryRes.status).toBe(200);
    expect(rscQueryRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(rscQueryRes.headers.get("X-RSC-Bypass")).toBe("1");
  });

  it("batches dirty profile cache tags, caps per-request tag count, and re-queues tags on Cloudflare error", async () => {
    const redis = getQueueRedis();
    const env = getEnv();
    const testKey = `test:cf:dirty:${uniqueTestId("batch")}`;
    tempRedisKeys.push(testKey);

    // Enqueue 5 tags including duplicates (Set deduplicates automatically)
    const tagsA = buildProfileCacheTags("id-1", "alpha", ["old-alpha"]);
    const tagsB = buildProfileCacheTags("id-2", "beta");
    await redis.sadd(testKey, ...tagsA, ...tagsA, ...tagsB);
    expect(await redis.scard(testKey)).toBe(5);

    // 1. Failing Cloudflare response -> tags must be atomically re-queued
    const failResult = await flushDirtyCacheTags({
      redis,
      redisKey: testKey,
      zoneId: "zone-test",
      apiToken: "token-test",
      apiBaseUrl: "https://cf-mock.invalid/client/v4",
      maxTagsPerRequest: 3,
      fetcher: async () => new Response("rate limited", { status: 429 }),
    });
    expect(failResult.requeued).toBe(true);
    expect(failResult.purgedCount).toBe(0);
    expect(await redis.scard(testKey)).toBe(5);

    // 2. Successful batched purge respects maxTagsPerRequest (3 then 2)
    const sentBatches: string[][] = [];
    const okFetcher: typeof fetch = async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { tags: string[] };
      sentBatches.push(parsed.tags);
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const batch1 = await flushDirtyCacheTags({
      redis,
      redisKey: testKey,
      zoneId: "zone-test",
      apiToken: "token-test",
      apiBaseUrl: "https://cf-mock.invalid/client/v4",
      maxTagsPerRequest: 3,
      fetcher: okFetcher,
    });
    expect(batch1.purgedCount).toBe(3);
    expect(batch1.remainingBacklog).toBe(2);

    const batch2 = await flushDirtyCacheTags({
      redis,
      redisKey: testKey,
      zoneId: "zone-test",
      apiToken: "token-test",
      apiBaseUrl: "https://cf-mock.invalid/client/v4",
      maxTagsPerRequest: 3,
      fetcher: okFetcher,
    });
    expect(batch2.purgedCount).toBe(2);
    expect(batch2.remainingBacklog).toBe(0);
    expect(sentBatches.flat().sort()).toEqual(
      ["p-id-1", "p-id-2", "s-alpha", "s-beta", "s-old-alpha"].sort()
    );

    // 3. Verify markProfileDirty writes expected tags on default queue key and clean up
    const liveTags = await markProfileDirty({
      profileId: "smoke-id",
      slug: "new-handle",
      extraSlugs: ["old-handle"],
      redis,
    });
    expect(liveTags).toEqual(["p-smoke-id", "s-new-handle", "s-old-handle"]);
    const present = await redis.smismember(env.CF_DIRTY_TAGS_REDIS_KEY, ...liveTags);
    expect(present).toEqual([1, 1, 1]);
    await redis.srem(env.CF_DIRTY_TAGS_REDIS_KEY, ...liveTags);
  });
});
