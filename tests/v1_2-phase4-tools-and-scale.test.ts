import "dotenv/config";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getLiveHealth } from "@/app/api/health/live/route";
import { GET as getReadyHealth } from "@/app/api/health/ready/route";
import sitemap from "@/app/sitemap";
import { getEnv } from "@/config/env";
import {
  buildPgPoolConfig,
  closeDb,
  getDb,
  isSeparateReadReplicaConfigured,
} from "@/db";
import {
  linkScans,
  profiles,
  slugRedirects,
  users,
  workspaceMembers,
  workspaces,
} from "@/db/schema";
import {
  evaluateReadinessProbe,
  markServerDraining,
  resetServerDrainingForTests,
} from "@/lib/health/probes";
import { closeRedis } from "@/lib/redis";
import { buildVcardContent } from "@/lib/renderer/vcard";
import { createDefaultTheme } from "@/lib/schemas/bio";
import {
  buildToolPageJsonLd,
  buildToolsHubJsonLd,
  getSeoToolBySlug,
  getSeoToolsCatalog,
  serializeJsonLd,
} from "@/lib/tools/catalog";
import { handlePublicLinkCheckRequest } from "@/lib/tools/link-checker";
import { handlePublicQrToolRequest } from "@/lib/tools/qr-tool";
import { handlePublicUsernameCheckRequest } from "@/lib/tools/username-checker";
import { buildUtmUrl } from "@/lib/tools/utm";
import { sha256Hex } from "@/lib/trust/crypto";
import { normalizeUrlForScan } from "@/lib/trust/web-risk";
import { proxy } from "@/proxy";
import { closeQueues } from "@/worker/queues";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

describe("v1.2 Phase 4: /tools/* SEO Micro-Tools & Scale-Out Readiness", () => {
  const createdUserIds: string[] = [];
  const createdLinkScanHashes: string[] = [];

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    resetServerDrainingForTests();
    const db = getDb();
    for (const hash of createdLinkScanHashes) {
      await db.delete(linkScans).where(eq(linkScans.urlHash, hash));
    }
    await cleanupUsersByIds(createdUserIds);
    await closeQueues();
    await closeRedis();
    await closeDb();
  });

  it("enforces SSRF/redirect/safety boundaries in Bio Link Checker and generates SVG/PNG in QR tool API", async () => {
    const db = getDb();
    const env = getEnv();
    const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];

    // 1. Block loopback, cloud metadata, platform self-DoS, and honeypot
    const privateRes = await handlePublicLinkCheckRequest(
      new Request("https://linklease.local/api/tools/check-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "http://169.254.169.254/latest/meta-data" }),
      }),
      { skipRateLimit: true, skipTurnstile: true, db }
    );
    expect(privateRes.status).toBe(400);

    const selfHostRes = await handlePublicLinkCheckRequest(
      new Request("https://linklease.local/api/tools/check-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: `https://${env.PUBLIC_HOST}/pricing` }),
      }),
      { skipRateLimit: true, skipTurnstile: true, dnsLookup: publicDns, db }
    );
    expect(selfHostRes.status).toBe(400);

    const honeypotRes = await handlePublicLinkCheckRequest(
      new Request("https://linklease.local/api/tools/check-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://example.org", _hp: "bot-filled" }),
      }),
      { skipRateLimit: true, skipTurnstile: true, db }
    );
    expect(honeypotRes.status).toBe(400);

    // 2. Block redirect hopping from a public host to an internal private address
    const ssrfRedirectRes = await handlePublicLinkCheckRequest(
      new Request("https://linklease.local/api/tools/check-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://public-hop.example.org/start" }),
      }),
      {
        skipRateLimit: true,
        skipTurnstile: true,
        db,
        dnsLookup: async (host) =>
          host === "public-hop.example.org"
            ? [{ address: "93.184.216.34", family: 4 }]
            : [{ address: "127.0.0.1", family: 4 }],
        fetcher: async () =>
          new Response(null, {
            status: 302,
            headers: { location: "http://internal-hop.example.org/secret" },
          }),
      }
    );
    expect(ssrfRedirectRes.status).toBe(400);

    // 3. Seed a cached unsafe scan for a test URL and confirm read-only detection without writes
    const flaggedUrl = `https://flagged-${uniqueTestId("p4")}.example.org/landing`;
    const flaggedHash = sha256Hex(normalizeUrlForScan(flaggedUrl));
    createdLinkScanHashes.push(flaggedHash);
    await db.insert(linkScans).values({
      urlHash: flaggedHash,
      normalizedUrl: normalizeUrlForScan(flaggedUrl),
      verdict: "SOCIAL_ENGINEERING",
      threatTypes: ["SOCIAL_ENGINEERING"],
      expiresAt: new Date(Date.now() + 3600_000),
    });

    const validRes = await handlePublicLinkCheckRequest(
      new Request("https://linklease.local/api/tools/check-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://short.example.org/go" }),
      }),
      {
        skipRateLimit: true,
        skipTurnstile: true,
        db,
        dnsLookup: publicDns,
        maxBytes: 2048,
        fetcher: async (inputUrl) => {
          const u = String(inputUrl);
          if (u === "https://short.example.org/go") {
            return new Response(null, {
              status: 301,
              headers: { location: flaggedUrl },
            });
          }
          return new Response(
            `<!doctype html><html><head>
              <title>Creator Launch &amp; Guide</title>
              <meta name="description" content="Launch notes" />
              <meta property="og:title" content="OG Launch Card" />
              <meta property="og:description" content="Shareable card summary" />
              <meta property="og:image" content="/assets/card.png" />
              <meta name="twitter:card" content="summary_large_image" />
              <link rel="canonical" href="/canonical-landing" />
            </head><body>${"x".repeat(4000)}</body></html>`,
            {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            }
          );
        },
      }
    );

    expect(validRes.status).toBe(200);
    expect(validRes.headers.get("Cache-Control")).toBe("private, no-store");
    const report = (await validRes.json()) as {
      finalUrl: string;
      status: number;
      truncated: boolean;
      hops: Array<{ status: number }>;
      safety: { policyStatus: string; cachedVerdict: string | null };
      metadata: {
        title: string | null;
        ogTitle: string | null;
        ogImage: string | null;
        canonicalUrl: string | null;
        twitterCard: string | null;
      };
    };
    expect(report.finalUrl).toBe(flaggedUrl);
    expect(report.status).toBe(200);
    expect(report.truncated).toBe(true);
    expect(report.hops).toHaveLength(2);
    expect(report.metadata.title).toBe("Creator Launch & Guide");
    expect(report.metadata.ogTitle).toBe("OG Launch Card");
    expect(report.metadata.ogImage).toBe(`${new URL(flaggedUrl).origin}/assets/card.png`);
    expect(report.metadata.canonicalUrl).toBe(`${new URL(flaggedUrl).origin}/canonical-landing`);
    expect(report.metadata.twitterCard).toBe("summary_large_image");
    expect(report.safety.policyStatus).toBe("blocked");
    expect(report.safety.cachedVerdict).toBe("SOCIAL_ENGINEERING");

    // 4. Public QR generator: reject unsafe schemes, return SVG + contrast, and return PNG binary
    const unsafeQr = await handlePublicQrToolRequest(
      new Request("https://linklease.local/api/tools/qr", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "javascript:alert(1)", format: "svg" }),
      }),
      { skipRateLimit: true }
    );
    expect(unsafeQr.status).toBe(400);

    const svgQrRes = await handlePublicQrToolRequest(
      new Request("https://linklease.local/api/tools/qr", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "https://example.org/creator",
          format: "svg",
          design: { moduleShape: "rounded", frameStyle: "pill_bottom", frameLabel: "Scan now" },
        }),
      }),
      { skipRateLimit: true }
    );
    expect(svgQrRes.status).toBe(200);
    const svgPayload = (await svgQrRes.json()) as {
      svg: string;
      contrast: { scannable: boolean; ratio: number };
    };
    expect(svgPayload.svg).toContain("<svg");
    expect(svgPayload.svg).toContain("Scan now");
    expect(svgPayload.contrast.scannable).toBe(true);

    const pngQrRes = await handlePublicQrToolRequest(
      new Request("https://linklease.local/api/tools/qr", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "https://example.org/creator", format: "png", width: 512 }),
      }),
      { skipRateLimit: true }
    );
    expect(pngQrRes.status).toBe(200);
    expect(pngQrRes.headers.get("Content-Type")).toBe("image/png");
    const pngBytes = new Uint8Array(await pngQrRes.arrayBuffer());
    // PNG magic signature: 89 50 4E 47
    expect(Array.from(pngBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("validates Username Checker availability & suggestions alongside pure UTM and vCard builders", async () => {
    const db = getDb();
    const uid = uniqueTestId("p4u");
    const takenSlug = `taken-${uid.slice(-6)}`;
    const redirectedSlug = `redir-${uid.slice(-6)}`;
    const freshSlug = `fresh-${uid.slice(-6)}`;

    createdUserIds.push(uid);
    await db.insert(users).values({
      id: uid,
      name: "Phase 4 Tester",
      email: `${uid}@example.com`,
      emailVerified: true,
    });
    const [ws] = await db
      .insert(workspaces)
      .values({
        ownerId: uid,
        name: "Phase 4 Workspace",
        subscriptionStatus: "ACTIVE",
        plan: "STARTER",
        accessExpiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    await db.insert(workspaceMembers).values({
      workspaceId: ws.id,
      userId: uid,
      role: "OWNER",
    });
    const [profile] = await db
      .insert(profiles)
      .values({
        workspaceId: ws.id,
        slug: takenSlug,
        displayName: "Taken Creator",
        bio: "Test bio",
        theme: createDefaultTheme(),
      })
      .returning();
    await db.insert(slugRedirects).values({
      oldSlug: redirectedSlug,
      profileId: profile.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    });

    // 1. Fresh handle -> available
    const availRes = await handlePublicUsernameCheckRequest(
      new Request("https://linklease.local/api/tools/username-check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle: `@${freshSlug}` }),
      }),
      { db, skipRateLimit: true }
    );
    expect(availRes.status).toBe(200);
    const availData = (await availRes.json()) as {
      available: boolean;
      normalized: string;
      previewUrl: string | null;
      claimPath: string | null;
    };
    expect(availData.available).toBe(true);
    expect(availData.normalized).toBe(freshSlug);
    expect(availData.previewUrl).toContain(`/${freshSlug}`);
    expect(availData.claimPath).toBe("/signup");

    // 2. Reserved ("tools"), taken, redirect-locked, and punycode handles
    for (const [handle, expectedCode] of [
      ["tools", "RESERVED"],
      [takenSlug, "TAKEN"],
      [redirectedSlug, "REDIRECT_LOCKED"],
      ["xn--bcher-kva", "HOMOGLYPH_REJECTED"],
    ] as const) {
      const res = await handlePublicUsernameCheckRequest(
        new Request("https://linklease.local/api/tools/username-check", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ handle }),
        }),
        { db, skipRateLimit: true }
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        available: boolean;
        code: string;
        suggestions: string[];
      };
      expect(body.available).toBe(false);
      expect(body.code).toBe(expectedCode);
      expect(JSON.stringify(body)).not.toContain(`${uid}@example.com`);
      if (expectedCode === "TAKEN" || expectedCode === "RESERVED") {
        expect(body.suggestions.length).toBeGreaterThan(0);
        expect(body.suggestions).not.toContain(takenSlug);
        expect(body.suggestions).not.toContain("tools");
      }
    }

    // 3. UTM builder preserves query params & hash fragments and rejects unsafe schemes
    const utmBuilt = buildUtmUrl({
      baseUrl: "example.org/launch?ref=bio&id=42#pricing",
      source: "Instagram Bio",
      medium: "Social",
      campaign: "Launch 2026",
    });
    expect(utmBuilt.ok).toBe(true);
    if (utmBuilt.ok) {
      expect(utmBuilt.finalUrl).toBe(
        "https://example.org/launch?ref=bio&id=42&utm_source=instagram_bio&utm_medium=social&utm_campaign=launch_2026#pricing"
      );
      expect(utmBuilt.preservedParams).toEqual([
        { key: "ref", value: "bio" },
        { key: "id", value: "42" },
      ]);
      expect(utmBuilt.hash).toBe("#pricing");
    }

    const unsafeUtm = buildUtmUrl({ baseUrl: "javascript:alert(1)", source: "x" });
    expect(unsafeUtm.ok).toBe(false);

    // 4. vCard builder generates RFC 6350 CRLF contact output with proper escaping
    const vcf = buildVcardContent({
      slug: "creator-demo",
      displayName: "Pat Rivera",
      profileUrl: "https://example.org/creator-demo",
      config: {
        enabled: true,
        fullName: "Pat Rivera",
        organization: "Studio, Inc; Labs",
        note: "Line 1\nLine 2",
      },
    });
    expect(vcf).toContain("BEGIN:VCARD\r\nVERSION:3.0\r\n");
    expect(vcf).toContain("ORG:Studio\\, Inc\\; Labs\r\n");
    expect(vcf).toContain("NOTE:Line 1\\nLine 2\r\n");
    expect(vcf.endsWith("END:VCARD\r\n")).toBe(true);
  });

  it("isolates /tools/* in proxy, emits sitemap & XSS-safe JSON-LD, and verifies PgBouncer/replica pooling & health probes", async () => {
    const env = getEnv();
    const publicHost = env.PUBLIC_HOST;

    // 1. Proxy routing: /tools/* works on PUBLIC_HOST and NEVER leaks onto custom domains
    const publicToolsReq = new NextRequest(`https://${publicHost}/tools/qr-code-generator`, {
      headers: { host: publicHost },
    });
    const publicToolsRes = proxy(publicToolsReq);
    expect(publicToolsRes.headers.get("x-middleware-rewrite")).toBeNull();

    const customDomainToolsReq = new NextRequest("https://creator-domain.example/tools/utm-builder", {
      headers: { host: "creator-domain.example" },
    });
    const customDomainToolsRes = proxy(customDomainToolsReq);
    expect(customDomainToolsRes.headers.get("x-middleware-rewrite")).toContain("/custom-host");

    const customDomainApiToolsReq = new NextRequest(
      "https://creator-domain.example/api/tools/check-link",
      { headers: { host: "creator-domain.example" } }
    );
    const customDomainApiToolsRes = proxy(customDomainApiToolsReq);
    expect(customDomainApiToolsRes.headers.get("x-middleware-rewrite")).toContain("/custom-host");

    const customDomainHealthReq = new NextRequest("https://creator-domain.example/api/health/live", {
      headers: { host: "creator-domain.example" },
    });
    expect(proxy(customDomainHealthReq).headers.get("x-middleware-rewrite")).toBeNull();

    // 2. Sitemap includes /tools and every catalog tool + JSON-LD escapes script-breaking chars
    const entries = await sitemap();
    const urls = entries.map((e) => e.url);
    expect(urls.some((u) => u.endsWith("/tools"))).toBe(true);
    for (const tool of getSeoToolsCatalog()) {
      expect(urls.some((u) => u.endsWith(`/tools/${tool.slug}`))).toBe(true);
    }

    const hubLd = buildToolsHubJsonLd({ publicBaseUrl: env.PUBLIC_URL, appName: env.APP_NAME });
    const qrTool = getSeoToolBySlug("qr-code-generator");
    expect(qrTool).not.toBeNull();
    const toolLd = buildToolPageJsonLd({
      tool: qrTool!,
      publicBaseUrl: env.PUBLIC_URL,
      appName: env.APP_NAME,
    });
    expect(serializeJsonLd(hubLd)).toContain("CollectionPage");
    expect(serializeJsonLd(toolLd)).toContain("WebApplication");
    const escaped = serializeJsonLd({ evil: "</script><script>alert(1)</script>" });
    expect(escaped).not.toContain("</script>");
    expect(escaped).toContain("\\u003c/script\\u003e");

    // 3. PgBouncer transaction pool config & read-replica detection
    const directCfg = buildPgPoolConfig("postgresql://user:pass@db:5432/app", 20, {
      DB_IDLE_TIMEOUT_MS: 30_000,
      DB_CONNECTION_TIMEOUT_MS: 5_000,
      DB_STATEMENT_TIMEOUT_MS: 15_000,
      DB_POOLER_MODE: "direct",
      NODE_ENV: "production",
    });
    expect(directCfg.statement_timeout).toBe(15_000);

    const txnCfg = buildPgPoolConfig("postgresql://user:pass@pgbouncer:6432/app", 20, {
      DB_IDLE_TIMEOUT_MS: 30_000,
      DB_CONNECTION_TIMEOUT_MS: 5_000,
      DB_STATEMENT_TIMEOUT_MS: 15_000,
      DB_POOLER_MODE: "transaction",
      NODE_ENV: "production",
    });
    expect(txnCfg.statement_timeout).toBeUndefined();

    expect(
      isSeparateReadReplicaConfigured({
        DATABASE_URL: "postgresql://u:p@primary:5432/db",
        DATABASE_READ_URL: undefined,
      })
    ).toBe(false);
    expect(
      isSeparateReadReplicaConfigured({
        DATABASE_URL: "postgresql://u:p@primary:5432/db",
        DATABASE_READ_URL: "postgresql://u:p@replica:5432/db",
      })
    ).toBe(true);

    // 4. Live & Ready probes: 200 healthy, 200 with replica check, 503 draining, 503 sanitized timeout
    const liveRes = await getLiveHealth();
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get("Cache-Control")).toBe("private, no-store");
    const liveBody = (await liveRes.json()) as { status: string; replicaId: string };
    expect(liveBody.status).toBe("alive");
    expect(liveBody.replicaId.length).toBeGreaterThan(0);

    const readyRes = await getReadyHealth();
    expect(readyRes.status).toBe(200);
    const readyBody = (await readyRes.json()) as {
      status: string;
      checks: { postgres: { status: string }; redisQueue: { status: string } };
      pool: { poolerMode: string };
    };
    expect(readyBody.status).toBe("ok");
    expect(readyBody.checks.postgres.status).toBe("ok");
    expect(readyBody.checks.redisQueue.status).toBe("ok");
    expect(readyBody.pool.poolerMode).toBe(env.DB_POOLER_MODE);

    const replicaProbe = await evaluateReadinessProbe({
      pingPrimaryDb: async () => 2,
      pingReplicaDb: async () => 4,
      pingRedisFn: async () => ({ queueMs: 1, cacheMs: 1 }),
      separateReadReplica: true,
    });
    expect(replicaProbe.httpStatus).toBe(200);
    expect(replicaProbe.body.checks?.postgresReadReplica?.latencyMs).toBe(4);

    markServerDraining();
    const drainingProbe = await evaluateReadinessProbe();
    expect(drainingProbe.httpStatus).toBe(503);
    expect(drainingProbe.body.status).toBe("draining");
    resetServerDrainingForTests();

    const degradedProbe = await evaluateReadinessProbe({
      pingPrimaryDb: async () => {
        throw new Error("FATAL: secret_internal_pg_password leaked");
      },
      pingRedisFn: async () => ({ queueMs: 1, cacheMs: 1 }),
    });
    expect(degradedProbe.httpStatus).toBe(503);
    expect(degradedProbe.body.status).toBe("degraded");
    expect(JSON.stringify(degradedProbe.body)).not.toContain("secret_internal_pg_password");
  });
});
