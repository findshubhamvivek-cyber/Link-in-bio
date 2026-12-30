import "dotenv/config";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as analyticsGet } from "@/app/api/v1/profiles/[profileId]/analytics/route";
import {
  DELETE as blockDelete,
  PATCH as blockPatch,
} from "@/app/api/v1/profiles/[profileId]/blocks/[blockId]/route";
import { POST as blocksReorderPost } from "@/app/api/v1/profiles/[profileId]/blocks/reorder/route";
import {
  GET as blocksGet,
  POST as blocksPost,
} from "@/app/api/v1/profiles/[profileId]/blocks/route";
import {
  DELETE as profileDelete,
  GET as profileDetailGet,
  PATCH as profileDetailPatch,
} from "@/app/api/v1/profiles/[profileId]/route";
import { GET as submissionsGet } from "@/app/api/v1/profiles/[profileId]/submissions/route";
import { GET as profilesGet, POST as profilesPost } from "@/app/api/v1/profiles/route";
import {
  DELETE as shortlinkDelete,
  PATCH as shortlinkPatch,
} from "@/app/api/v1/shortlinks/[shortLinkId]/route";
import { GET as shortlinksGet, POST as shortlinksPost } from "@/app/api/v1/shortlinks/route";
import { GET as workspaceGet } from "@/app/api/v1/workspace/route";
import { getEnv, resetEnvCacheForTests } from "@/config/env";
import { closeDb, getDb } from "@/db";
import {
  analyticsHourlyRollups,
  apiKeys,
  blocks,
  formSubmissions,
  profiles,
  users,
  workspaceMembers,
  workspaces,
} from "@/db/schema";
import { buildApiV1OpenApiSpec } from "@/lib/api/openapi";
import { getApiScopeCatalog } from "@/lib/api/scopes";
import { authenticateApiV1Request } from "@/lib/api/v1-auth";
import { exportUserAccountData } from "@/lib/compliance/hard-delete";
import { closeRedis, getCacheRedis } from "@/lib/redis";
import { createDefaultTheme } from "@/lib/schemas/bio";
import { proxy } from "@/proxy";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { closeQueues } from "@/worker/queues";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("v1.2 Phase 1: Public REST API (/api/v1/*) & Scoped API Keys", () => {
  const createdUserIds: string[] = [];
  const createdCacheKeys: string[] = [];

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    const cacheRedis = getCacheRedis();
    for (const key of createdCacheKeys) {
      await cacheRedis.del(key);
    }
    await cleanupUsersByIds(createdUserIds);
    await closeQueues();
    await closeRedis();
    await closeDb();
  });

  async function seedWorkspaceUser(options: {
    prefix: string;
    plan: "STARTER" | "PRO";
    status?: "ACTIVE" | "LITE" | "TRIALING";
    accessExpiresAt?: Date;
  }) {
    const db = getDb();
    const id = uniqueTestId(options.prefix);
    const userId = `u-${id}`;
    const email = `${id}@example.com`;
    const slug = `${id}-bio`;

    await db.insert(users).values({
      id: userId,
      name: `API ${options.prefix}`,
      email,
      emailVerified: true,
      role: "USER",
      timezone: "UTC",
    });
    createdUserIds.push(userId);

    const [ws] = await db
      .insert(workspaces)
      .values({
        name: `Workspace ${id}`,
        ownerId: userId,
        plan: options.plan,
        subscriptionStatus: options.status ?? "ACTIVE",
        accessExpiresAt: options.accessExpiresAt ?? new Date(Date.now() + 30 * DAY_MS),
        profileLimit: options.plan === "PRO" ? 5 : 1,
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
        displayName: `Creator ${options.prefix}`,
        bio: "API test profile",
        theme: createDefaultTheme(),
        isNoindex: false,
      })
      .returning();

    const ctx = await createTRPCContext({
      headers: new Headers(),
      skipRateLimit: true,
      workspaceIdOverride: ws.id,
      userOverride: {
        id: userId,
        email,
        name: `API ${options.prefix}`,
        emailVerified: true,
        role: "USER",
        timezone: "UTC",
        twoFactorEnabled: false,
      },
    });

    return { userId, email, slug, workspace: ws, profile, caller: createCaller(ctx) };
  }

  function bearerRequest(
    path: string,
    rawKey: string | null,
    init: { method?: string; body?: string } = {}
  ): Request {
    const headers: Record<string, string> = {};
    if (rawKey !== null) {
      headers.Authorization = `Bearer ${rawKey}`;
    }
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    return new Request(`http://localhost:3000${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body,
    });
  }

  it("enforces Pro gating, transactional quota locks, atomic rotation/revocation, and secret-free GDPR export", async () => {
    const db = getDb();
    const env = getEnv();

    const starter = await seedWorkspaceUser({ prefix: "akst", plan: "STARTER" });
    const pro = await seedWorkspaceUser({ prefix: "akpr", plan: "PRO" });

    // Starter cannot create API keys
    await expect(
      starter.caller.apiKey.create({
        name: "Blocked Starter Key",
        scopes: ["workspace:read"],
      })
    ).rejects.toThrow(/Pro plan/i);

    // Pro creates a scoped key; raw secret is returned once and never stored plaintext in DB
    const created = await pro.caller.apiKey.create({
      name: "Primary Sync",
      scopes: ["workspace:read", "profiles:read"],
      expiresInDays: 30,
    });
    expect(created.rawKey.startsWith(`${env.API_KEY_PREFIX}_`)).toBe(true);
    expect(created.apiKey.status).toBe("ACTIVE");
    expect(created.apiKey.expiresAt).not.toBeNull();

    const [dbRow] = await db.select().from(apiKeys).where(eq(apiKeys.id, created.apiKey.id));
    expect(dbRow.keyHash).not.toContain(created.rawKey);
    expect(dbRow.keyHash).toHaveLength(64);

    // Concurrent quota race: fill up to MAX_API_KEYS_PER_WORKSPACE under FOR UPDATE lock
    const remainingSlots = env.MAX_API_KEYS_PER_WORKSPACE - 1;
    const burst = await Promise.allSettled(
      Array.from({ length: remainingSlots + 3 }, (_, idx) =>
        pro.caller.apiKey.create({
          name: `Burst Key ${idx}`,
          scopes: ["workspace:read"],
        })
      )
    );
    const succeeded = burst.filter((r) => r.status === "fulfilled");
    const rejected = burst.filter((r) => r.status === "rejected");
    expect(succeeded).toHaveLength(remainingSlots);
    expect(rejected).toHaveLength(3);

    // Atomic rotation succeeds even when workspace is at active key cap (revokes old + mints new in one tx)
    const rotated = await pro.caller.apiKey.rotate({ keyId: created.apiKey.id });
    expect(rotated.revokedKeyId).toBe(created.apiKey.id);
    expect(rotated.rawKey).not.toBe(created.rawKey);
    expect(rotated.apiKey.scopes).toEqual(["workspace:read", "profiles:read"]);

    // Old rotated key is immediately rejected (401), new key succeeds (200)
    const oldRes = await workspaceGet(bearerRequest("/api/v1/workspace", created.rawKey));
    expect(oldRes.status).toBe(401);
    const newRes = await workspaceGet(bearerRequest("/api/v1/workspace", rotated.rawKey));
    expect(newRes.status).toBe(200);

    // Downgrading to Starter still allows revoking existing keys
    await db
      .update(workspaces)
      .set({ plan: "STARTER" })
      .where(eq(workspaces.id, pro.workspace.id));
    const revoked = await pro.caller.apiKey.revoke({ keyId: rotated.apiKey.id });
    expect(revoked.status).toBe("REVOKED");

    // GDPR export includes API key metadata and NEVER leaks keyHash or raw secrets
    const exported = await exportUserAccountData(db, pro.userId);
    expect(exported.bundle.apiKeys.length).toBeGreaterThanOrEqual(2);
    const serializedExport = JSON.stringify(exported.bundle);
    expect(serializedExport).toContain(created.apiKey.keyPrefix);
    expect(serializedExport).not.toContain(dbRow.keyHash);
    expect(serializedExport).not.toContain(created.rawKey);
    expect(serializedExport).not.toContain(rotated.rawKey);
  });

  it("enforces Bearer auth security, scope/plan/Lite rules, 413 body cap, rate limits, and custom-domain host isolation", async () => {
    const db = getDb();
    const env = getEnv();
    const cacheRedis = getCacheRedis();
    const pro = await seedWorkspaceUser({ prefix: "aksec", plan: "PRO" });

    const readOnly = await pro.caller.apiKey.create({
      name: "Read Only Key",
      scopes: ["workspace:read", "profiles:read", "shortlinks:read", "analytics:read"],
    });
    const fullWrite = await pro.caller.apiKey.create({
      name: "Full Write Key",
      scopes: ["workspace:read", "profiles:write", "blocks:write", "shortlinks:write"],
    });

    createdCacheKeys.push(
      `rl:api_v1_key:${readOnly.apiKey.id}`,
      `rl:api_v1_key:${fullWrite.apiKey.id}`,
      `rl:api_v1_ws:${pro.workspace.id}`,
      `apikey:touch:${readOnly.apiKey.id}`,
      `apikey:touch:${fullWrite.apiKey.id}`
    );

    // Missing / malformed Authorization header -> 401 with strict no-store headers
    const noAuthRes = await workspaceGet(bearerRequest("/api/v1/workspace", null));
    expect(noAuthRes.status).toBe(401);
    expect(noAuthRes.headers.get("cache-control")).toBe("private, no-store");
    expect(noAuthRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(noAuthRes.headers.get("vary")).toBe("Authorization");

    // Read-only key gets 200 on GET with X-RateLimit headers, 403 insufficient_scope on POST
    const okGet = await profilesGet(bearerRequest("/api/v1/profiles", readOnly.rawKey));
    expect(okGet.status).toBe(200);
    expect(okGet.headers.get("x-ratelimit-limit")).toBeTruthy();
    expect(okGet.headers.get("x-ratelimit-remaining")).toBeTruthy();

    const forbiddenWrite = await profilesPost(
      bearerRequest("/api/v1/profiles", readOnly.rawKey, {
        method: "POST",
        body: JSON.stringify({ slug: uniqueTestId("denied"), displayName: "Denied" }),
      })
    );
    expect(forbiddenWrite.status).toBe(403);
    const forbiddenJson = (await forbiddenWrite.json()) as { error: { code: string } };
    expect(forbiddenJson.error.code).toBe("insufficient_scope");

    // Oversized body (> API_V1_MAX_BODY_BYTES) -> 413; malformed JSON -> 400; invalid UUID -> 404
    const hugeRes = await profilesPost(
      bearerRequest("/api/v1/profiles", fullWrite.rawKey, {
        method: "POST",
        body: JSON.stringify({ pad: "x".repeat(env.API_V1_MAX_BODY_BYTES + 256) }),
      })
    );
    expect(hugeRes.status).toBe(413);

    const badJsonRes = await profilesPost(
      bearerRequest("/api/v1/profiles", fullWrite.rawKey, {
        method: "POST",
        body: "{not-json",
      })
    );
    expect(badJsonRes.status).toBe(400);

    const badUuidRes = await profileDetailGet(
      bearerRequest("/api/v1/profiles/not-a-uuid", readOnly.rawKey),
      { params: Promise.resolve({ profileId: "not-a-uuid" }) }
    );
    expect(badUuidRes.status).toBe(404);

    // Expired key -> 401 api_key_expired
    await db
      .update(apiKeys)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(apiKeys.id, readOnly.apiKey.id));
    const expiredRes = await workspaceGet(bearerRequest("/api/v1/workspace", readOnly.rawKey));
    expect(expiredRes.status).toBe(401);
    expect(((await expiredRes.json()) as { error: { code: string } }).error.code).toBe(
      "api_key_expired"
    );
    await db
      .update(apiKeys)
      .set({ expiresAt: null })
      .where(eq(apiKeys.id, readOnly.apiKey.id));

    // Soft-deleted owner -> 401 account_unavailable
    await db
      .update(users)
      .set({ deletedAt: new Date() })
      .where(eq(users.id, pro.userId));
    const deletedUserRes = await workspaceGet(
      bearerRequest("/api/v1/workspace", fullWrite.rawKey)
    );
    expect(deletedUserRes.status).toBe(401);
    await db.update(users).set({ deletedAt: null }).where(eq(users.id, pro.userId));

    // Lite mode: read endpoints stay accessible (with Lite masking), writes return 403 lite_mode_read_only
    await pro.caller.shortlink.create({
      title: "Lite Check Link",
      destinationUrl: "https://example.org/lite-check",
    });
    await db
      .update(workspaces)
      .set({ subscriptionStatus: "LITE", accessExpiresAt: new Date(Date.now() - DAY_MS) })
      .where(eq(workspaces.id, pro.workspace.id));

    const liteShortRes = await shortlinksGet(
      bearerRequest("/api/v1/shortlinks", readOnly.rawKey)
    );
    expect(liteShortRes.status).toBe(200);
    const liteShortJson = (await liteShortRes.json()) as {
      isLiteMode: boolean;
      shortLinks: Array<{ clickCount: number | null }>;
    };
    expect(liteShortJson.isLiteMode).toBe(true);
    expect(liteShortJson.shortLinks.every((sl) => sl.clickCount === null)).toBe(true);

    const liteWriteRes = await profilesPost(
      bearerRequest("/api/v1/profiles", fullWrite.rawKey, {
        method: "POST",
        body: JSON.stringify({ slug: uniqueTestId("litew"), displayName: "Blocked Lite" }),
      })
    );
    expect(liteWriteRes.status).toBe(403);
    expect(((await liteWriteRes.json()) as { error: { code: string } }).error.code).toBe(
      "lite_mode_read_only"
    );

    // PRO -> STARTER downgrade immediately blocks /api/v1/* with 403 pro_plan_required
    await db
      .update(workspaces)
      .set({
        plan: "STARTER",
        subscriptionStatus: "ACTIVE",
        accessExpiresAt: new Date(Date.now() + 30 * DAY_MS),
      })
      .where(eq(workspaces.id, pro.workspace.id));

    const starterBlocked = await workspaceGet(
      bearerRequest("/api/v1/workspace", readOnly.rawKey)
    );
    expect(starterBlocked.status).toBe(403);
    expect(((await starterBlocked.json()) as { error: { code: string } }).error.code).toBe(
      "pro_plan_required"
    );

    // Restore PRO and verify sliding-window rate limit triggers 429 + Retry-After
    await db
      .update(workspaces)
      .set({ plan: "PRO" })
      .where(eq(workspaces.id, pro.workspace.id));
    const origKeyMax = process.env.RATE_LIMIT_API_KEY_MAX;
    try {
      process.env.RATE_LIMIT_API_KEY_MAX = "10";
      resetEnvCacheForTests();
      await cacheRedis.del(`rl:api_v1_key:${fullWrite.apiKey.id}`);

      let limitedResp: Response | null = null;
      for (let i = 0; i < 12; i++) {
        const res = await authenticateApiV1Request(
          bearerRequest("/api/v1/workspace", fullWrite.rawKey),
          { requiredScope: "workspace:read", db, cacheRedis }
        );
        if (!res.ok) {
          limitedResp = res.response;
          break;
        }
      }
      expect(limitedResp?.status).toBe(429);
      expect(Number(limitedResp?.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    } finally {
      if (origKeyMax === undefined) {
        delete process.env.RATE_LIMIT_API_KEY_MAX;
      } else {
        process.env.RATE_LIMIT_API_KEY_MAX = origKeyMax;
      }
      resetEnvCacheForTests();
    }

    // Custom domain host isolation: /api/v1/* on unknown custom host rewrites to /custom-host (never leaks SaaS API)
    const customHostReq = new NextRequest("https://creator-custom.example.org/api/v1/workspace", {
      headers: { host: "creator-custom.example.org" },
    });
    const proxyRes = proxy(customHostReq);
    expect(proxyRes.headers.get("x-middleware-rewrite")).toContain("/custom-host");
  });

  it("supports full REST CRUD parity, cross-tenant isolation, gate secret redaction, paginated submissions, and dynamic OpenAPI 3.1", async () => {
    const db = getDb();
    const env = getEnv();
    const now = new Date();

    const tenantA = await seedWorkspaceUser({ prefix: "akcrA", plan: "PRO" });
    const tenantB = await seedWorkspaceUser({ prefix: "akcrB", plan: "PRO" });

    const keyA = await tenantA.caller.apiKey.create({
      name: "Tenant A Full",
      scopes: [
        "workspace:read",
        "profiles:write",
        "blocks:write",
        "shortlinks:write",
        "forms:read",
        "analytics:read",
      ],
    });
    const keyB = await tenantB.caller.apiKey.create({
      name: "Tenant B Full",
      scopes: ["profiles:write", "blocks:write", "shortlinks:write", "forms:read", "analytics:read"],
    });

    createdCacheKeys.push(
      `rl:api_v1_key:${keyA.apiKey.id}`,
      `rl:api_v1_key:${keyB.apiKey.id}`,
      `rl:api_v1_ws:${tenantA.workspace.id}`,
      `rl:api_v1_ws:${tenantB.workspace.id}`,
      `apikey:touch:${keyA.apiKey.id}`,
      `apikey:touch:${keyB.apiKey.id}`
    );

    // 1. Create & update a second profile via REST API
    const newSlug = uniqueTestId("restp");
    const createProfRes = await profilesPost(
      bearerRequest("/api/v1/profiles", keyA.rawKey, {
        method: "POST",
        body: JSON.stringify({
          slug: newSlug,
          displayName: "REST Created Bio",
          bio: "Managed via API v1",
        }),
      })
    );
    expect(createProfRes.status).toBe(201);
    const { profile: secondProfile } = (await createProfRes.json()) as {
      profile: { id: string; slug: string; publicUrl: string };
    };
    expect(secondProfile.slug).toBe(newSlug);

    const patchProfRes = await profileDetailPatch(
      bearerRequest(`/api/v1/profiles/${secondProfile.id}`, keyA.rawKey, {
        method: "PATCH",
        body: JSON.stringify({ displayName: "REST Updated Bio" }),
      }),
      { params: Promise.resolve({ profileId: secondProfile.id }) }
    );
    expect(patchProfRes.status).toBe(200);

    // Cross-tenant isolation: Tenant B cannot read Tenant A's profile
    const crossTenantProf = await profileDetailGet(
      bearerRequest(`/api/v1/profiles/${secondProfile.id}`, keyB.rawKey),
      { params: Promise.resolve({ profileId: secondProfile.id }) }
    );
    expect(crossTenantProf.status).toBe(404);

    // 2. Blocks CRUD: create password-gated block & verify passwordHash is stripped; verify path-resource binding & partial reorder
    const createBlock1 = await blocksPost(
      bearerRequest(`/api/v1/profiles/${secondProfile.id}/blocks`, keyA.rawKey, {
        method: "POST",
        body: JSON.stringify({
          type: "LINK",
          title: "Secret Asset",
          url: "https://example.org/vip-asset",
          data: { v: 1, openInNewTab: true },
          gateConfig: { type: "password", password: "supersecretpassword" },
        }),
      }),
      { params: Promise.resolve({ profileId: secondProfile.id }) }
    );
    expect(createBlock1.status).toBe(201);
    const block1Json = (await createBlock1.json()) as {
      block: { id: string; gate?: { type: string }; gateConfig?: unknown };
    };
    expect(block1Json.block.gate?.type).toBe("password");
    expect(JSON.stringify(block1Json)).not.toContain("scrypt$");
    expect(JSON.stringify(block1Json)).not.toContain("supersecretpassword");

    const createBlock2 = await blocksPost(
      bearerRequest(`/api/v1/profiles/${secondProfile.id}/blocks`, keyA.rawKey, {
        method: "POST",
        body: JSON.stringify({
          type: "LINK",
          title: "Second Link",
          url: "https://example.org/second",
          data: { v: 1, openInNewTab: true },
        }),
      }),
      { params: Promise.resolve({ profileId: secondProfile.id }) }
    );
    expect(createBlock2.status).toBe(201);
    const { block: block2 } = (await createBlock2.json()) as { block: { id: string } };

    // Strict path-resource binding: mutating secondProfile's block via tenantA's first profile path returns 404
    const wrongProfilePath = await blockPatch(
      bearerRequest(
        `/api/v1/profiles/${tenantA.profile.id}/blocks/${block1Json.block.id}`,
        keyA.rawKey,
        { method: "PATCH", body: JSON.stringify({ title: "Wrong Path" }) }
      ),
      {
        params: Promise.resolve({
          profileId: tenantA.profile.id,
          blockId: block1Json.block.id,
        }),
      }
    );
    expect(wrongProfilePath.status).toBe(404);

    // Partial reorder: specifying [block2.id] puts block2 first and preserves omitted block1
    const reorderRes = await blocksReorderPost(
      bearerRequest(`/api/v1/profiles/${secondProfile.id}/blocks/reorder`, keyA.rawKey, {
        method: "POST",
        body: JSON.stringify({ orderedBlockIds: [block2.id] }),
      }),
      { params: Promise.resolve({ profileId: secondProfile.id }) }
    );
    expect(reorderRes.status).toBe(200);

    const listBlocksRes = await blocksGet(
      bearerRequest(`/api/v1/profiles/${secondProfile.id}/blocks`, keyA.rawKey),
      { params: Promise.resolve({ profileId: secondProfile.id }) }
    );
    expect(listBlocksRes.status).toBe(200);
    const listBlocksJson = (await listBlocksRes.json()) as {
      blocks: Array<{ id: string }>;
    };
    expect(listBlocksJson.blocks.map((b) => b.id)).toEqual([block2.id, block1Json.block.id]);

    // Soft-delete block2
    const delBlockRes = await blockDelete(
      bearerRequest(
        `/api/v1/profiles/${secondProfile.id}/blocks/${block2.id}`,
        keyA.rawKey,
        { method: "DELETE" }
      ),
      { params: Promise.resolve({ profileId: secondProfile.id, blockId: block2.id }) }
    );
    expect(delBlockRes.status).toBe(200);

    // 3. Paginated form submissions (omits submitterIpHash)
    const [formBlock] = await db
      .insert(blocks)
      .values({
        profileId: secondProfile.id,
        type: "FORM",
        layout: "card",
        title: "Newsletter",
        orderKey: "000010",
        data: {
          v: 1,
          submitLabel: "Join",
          successMessage: "Joined",
          notifyCreatorEmail: false,
          fields: [{ id: "email", label: "Email", type: "email", required: true }],
        },
      })
      .returning();

    await db.insert(formSubmissions).values([
      {
        profileId: secondProfile.id,
        blockId: formBlock.id,
        workspaceId: tenantA.workspace.id,
        email: "first@example.org",
        answers: { email: "first@example.org" },
        sourceType: "FORM",
        submitterIpHash: "sensitive-ip-hash-1",
        createdAt: new Date(now.getTime() - 20_000),
      },
      {
        profileId: secondProfile.id,
        blockId: formBlock.id,
        workspaceId: tenantA.workspace.id,
        email: "second@example.org",
        answers: { email: "second@example.org" },
        sourceType: "FORM",
        submitterIpHash: "sensitive-ip-hash-2",
        createdAt: new Date(now.getTime() - 10_000),
      },
    ]);

    const subPage1 = await submissionsGet(
      bearerRequest(
        `/api/v1/profiles/${secondProfile.id}/submissions?limit=1&blockId=${formBlock.id}`,
        keyA.rawKey
      ),
      { params: Promise.resolve({ profileId: secondProfile.id }) }
    );
    expect(subPage1.status).toBe(200);
    const subPage1Text = await subPage1.text();
    expect(subPage1Text).not.toContain("sensitive-ip-hash");
    const subPage1Json = JSON.parse(subPage1Text) as {
      submissions: Array<{ email: string }>;
      nextCursor: string | null;
    };
    expect(subPage1Json.submissions).toHaveLength(1);
    expect(subPage1Json.submissions[0].email).toBe("second@example.org");
    expect(subPage1Json.nextCursor).not.toBeNull();

    const subPage2 = await submissionsGet(
      bearerRequest(
        `/api/v1/profiles/${secondProfile.id}/submissions?limit=1&cursor=${encodeURIComponent(subPage1Json.nextCursor!)}`,
        keyA.rawKey
      ),
      { params: Promise.resolve({ profileId: secondProfile.id }) }
    );
    expect(subPage2.status).toBe(200);
    const subPage2Json = (await subPage2.json()) as {
      submissions: Array<{ email: string }>;
      nextCursor: string | null;
    };
    expect(subPage2Json.submissions).toHaveLength(1);
    expect(subPage2Json.submissions[0].email).toBe("first@example.org");
    expect(subPage2Json.nextCursor).toBeNull();

    // 4. Analytics summary via REST API
    const bucketHour = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours())
    );
    await db.insert(analyticsHourlyRollups).values([
      {
        profileId: secondProfile.id,
        bucketHour,
        eventType: "VIEW",
        blockKey: "",
        pageMode: "FULL",
        referrerHost: "direct",
        count: 11,
      },
      {
        profileId: secondProfile.id,
        bucketHour,
        eventType: "QR_SCAN",
        blockKey: "",
        pageMode: "FULL",
        referrerHost: "direct",
        count: 4,
      },
    ]);
    const anaRes = await analyticsGet(
      bearerRequest(`/api/v1/profiles/${secondProfile.id}/analytics?days=7`, keyA.rawKey),
      { params: Promise.resolve({ profileId: secondProfile.id }) }
    );
    expect(anaRes.status).toBe(200);
    const anaJson = (await anaRes.json()) as {
      analytics: { totals: { views: number; qrScans: number } };
    };
    expect(anaJson.analytics.totals.views).toBe(11);
    expect(anaJson.analytics.totals.qrScans).toBe(4);

    // 5. Shortlinks CRUD + loop rejection via REST API
    const slCreateRes = await shortlinksPost(
      bearerRequest("/api/v1/shortlinks", keyA.rawKey, {
        method: "POST",
        body: JSON.stringify({
          title: "Launch Deal",
          destinationUrl: "https://example.org/launch-deal",
          profileId: secondProfile.id,
        }),
      })
    );
    expect(slCreateRes.status).toBe(201);
    const { shortLink: createdSl } = (await slCreateRes.json()) as {
      shortLink: { id: string; code: string };
    };

    const loopRes = await shortlinksPost(
      bearerRequest("/api/v1/shortlinks", keyA.rawKey, {
        method: "POST",
        body: JSON.stringify({
          title: "Self Loop",
          destinationUrl: `${env.PUBLIC_URL.replace(/\/$/, "")}/s/${createdSl.code}`,
        }),
      })
    );
    expect(loopRes.status).toBe(400);

    const slPatchRes = await shortlinkPatch(
      bearerRequest(`/api/v1/shortlinks/${createdSl.id}`, keyA.rawKey, {
        method: "PATCH",
        body: JSON.stringify({ title: "Updated Deal", isActive: false }),
      }),
      { params: Promise.resolve({ shortLinkId: createdSl.id }) }
    );
    expect(slPatchRes.status).toBe(200);

    const slDelRes = await shortlinkDelete(
      bearerRequest(`/api/v1/shortlinks/${createdSl.id}`, keyA.rawKey, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ shortLinkId: createdSl.id }) }
    );
    expect(slDelRes.status).toBe(200);

    // 6. Delete second profile via REST API
    const delProfRes = await profileDelete(
      bearerRequest(`/api/v1/profiles/${secondProfile.id}`, keyA.rawKey, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ profileId: secondProfile.id }) }
    );
    expect(delProfRes.status).toBe(200);

    // 7. Dynamic OpenAPI 3.1 spec reflects runtime config & all scopes
    const spec = buildApiV1OpenApiSpec();
    expect(spec.openapi).toBe("3.1.0");
    const serializedSpec = JSON.stringify(spec);
    expect(serializedSpec).toContain(`${env.APP_URL.replace(/\/$/, "")}/api/v1`);
    expect(serializedSpec).toContain(env.APP_NAME);
    for (const scope of getApiScopeCatalog()) {
      expect(serializedSpec).toContain(scope.id);
    }
  });
});
