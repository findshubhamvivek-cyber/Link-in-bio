import "dotenv/config";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getEnv, resetEnvCacheForTests } from "@/config/env";
import { closeDb, getDb } from "@/db";
import {
  adminAuditLog,
  aiEditSessions,
  aiUsageLedger,
  blocks,
  profiles,
  profileTabs,
  prospectClaims,
  users,
  workspaceMembers,
  workspaces,
} from "@/db/schema";
import { getWorkspaceAiQuotaSnapshot } from "@/lib/ai/client";
import {
  applyAiEditSession,
  generateAiWordmark,
  previewAiPageEdit,
  saveProfileWordmark,
  undoAiEditSession,
  updateProfileAiChatSettings,
} from "@/lib/ai/studio";
import { sanitizeWordmarkSvg } from "@/lib/ai/svg-sanitizer";
import { handlePublicVisitorChat } from "@/lib/ai/visitor-chat";
import { exportUserAccountData } from "@/lib/compliance/hard-delete";
import { reverseProspectClaim } from "@/lib/growth/claim-reversal";
import { hashOpaqueToken } from "@/lib/growth/prospect-pool";
import { runMaintenanceCleanup } from "@/lib/maintenance/cleanup";
import { closeRedis } from "@/lib/redis";
import { buildPublicBioInlineScript, renderPublicBioHtml } from "@/lib/renderer/html";
import { renderBioResponseForSlug } from "@/lib/renderer/serve-bio";
import { createDefaultTheme, migrateProfileSettings } from "@/lib/schemas/bio";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { closeQueues } from "@/worker/queues";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

const DAY_MS = 24 * 60 * 60 * 1000;

function makeMockOpenAiResponse(content: string, promptTokens = 120, completionTokens = 80) {
  return new Response(
    JSON.stringify({
      model: "mock-ai-model-v1",
      choices: [{ message: { content } }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

describe("v1.2 Phase 3: AI Studio & Visitor AI Chat", () => {
  const createdUserIds: string[] = [];
  const createdProfileIds: string[] = [];

  const envSnapshot = {
    AI_API_BASE_URL: process.env.AI_API_BASE_URL,
    AI_API_KEY: process.env.AI_API_KEY,
    AI_MODEL: process.env.AI_MODEL,
    AI_QUOTA_STARTER_MONTHLY_TOKENS: process.env.AI_QUOTA_STARTER_MONTHLY_TOKENS,
    AI_EDITOR_MAX_TOKENS: process.env.AI_EDITOR_MAX_TOKENS,
  };

  function restoreAiEnv() {
    for (const [k, v] of Object.entries(envSnapshot)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetEnvCacheForTests();
  }

  function enableMockAiEnv(overrides: Record<string, string> = {}) {
    process.env.AI_API_BASE_URL = "https://ai.mock.invalid/v1";
    process.env.AI_API_KEY = "sk-test-mock-key";
    process.env.AI_MODEL = "mock-ai-model-v1";
    process.env.AI_QUOTA_STARTER_MONTHLY_TOKENS = "50000";
    process.env.AI_EDITOR_MAX_TOKENS = "600";
    for (const [k, v] of Object.entries(overrides)) {
      process.env[k] = v;
    }
    resetEnvCacheForTests();
  }

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    restoreAiEnv();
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
  }) {
    const db = getDb();
    const id = uniqueTestId(options.prefix);
    const userId = `u-${id}`;
    const email = `${id}@example.com`;
    const slug = `${id}-bio`;

    await db.insert(users).values({
      id: userId,
      name: `AI ${options.prefix}`,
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
        name: `AI WS ${options.prefix}`,
        ownerId: userId,
        plan: options.plan ?? "STARTER",
        subscriptionStatus: status,
        accessExpiresAt:
          status === "LITE"
            ? new Date(Date.now() - DAY_MS)
            : new Date(Date.now() + 30 * DAY_MS),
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
        bio: "Original creator bio",
        theme: createDefaultTheme(),
      })
      .returning();

    return { userId, email, workspace, profile };
  }

  it("validates AI Page Editor preview/apply/1-click undo, blocks safety violations, enforces FOR UPDATE token quota, and rolls back reservations on upstream errors", async () => {
    const db = getDb();
    const owner = await seedWorkspaceUser({ prefix: "ai1" });

    const [blockA] = await db
      .insert(blocks)
      .values({
        profileId: owner.profile.id,
        type: "LINK",
        title: "Portfolio",
        url: "https://example.com/portfolio",
        orderKey: "000001",
        data: { v: 1, openInNewTab: true, subtitle: "Old subtitle" },
      })
      .returning();

    const [blockB] = await db
      .insert(blocks)
      .values({
        profileId: owner.profile.id,
        type: "LINK",
        title: "Newsletter",
        url: "https://example.com/newsletter",
        orderKey: "000002",
        data: { v: 1, openInNewTab: true },
      })
      .returning();

    // 1. Unconfigured provider fails cleanly with SERVICE_UNAVAILABLE
    delete process.env.AI_API_KEY;
    resetEnvCacheForTests();
    await expect(
      previewAiPageEdit(
        {
          workspaceId: owner.workspace.id,
          profileId: owner.profile.id,
          userId: owner.userId,
          prompt: "Make my bio punchier",
        },
        { db, skipRateLimit: true }
      )
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    enableMockAiEnv();

    // 2. Upstream 500 error rolls back reservation so 0 tokens are charged
    await expect(
      previewAiPageEdit(
        {
          workspaceId: owner.workspace.id,
          profileId: owner.profile.id,
          userId: owner.userId,
          prompt: "Refresh my styling",
        },
        {
          db,
          skipRateLimit: true,
          fetcher: async () => new Response("Upstream outage", { status: 500 }),
        }
      )
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    const quotaAfterError = await getWorkspaceAiQuotaSnapshot(
      owner.workspace.id,
      owner.workspace.plan,
      { db }
    );
    expect(quotaAfterError.usedTokens).toBe(0);

    // 3. Content rules block phishing / crypto-doubling phrases generated by LLM
    await expect(
      previewAiPageEdit(
        {
          workspaceId: owner.workspace.id,
          profileId: owner.profile.id,
          userId: owner.userId,
          prompt: "Rewrite bio",
        },
        {
          db,
          skipRateLimit: true,
          fetcher: async () =>
            makeMockOpenAiResponse(
              JSON.stringify({
                summary: "Update bio",
                bio: "Send crypto to double your bitcoin guaranteed!",
              })
            ),
        }
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // 4. Valid Preview -> strips unknown foreign blockId, computes diffs, does NOT mutate live profile yet
    const preview = await previewAiPageEdit(
      {
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        userId: owner.userId,
        prompt: "Switch to warm editorial style and swap link order",
      },
      {
        db,
        skipRateLimit: true,
        fetcher: async () =>
          makeMockOpenAiResponse(
            JSON.stringify({
              summary: "Switched to warm editorial palette and reordered links",
              displayName: "Creator Editorial",
              bio: "Design essays, workshops, and studio notes.",
              theme: {
                fontPair: "editorial",
                buttonRadius: "pill",
                accentColor: "#B45309",
              },
              blockEdits: [
                { blockId: blockA.id, title: "Selected Works", subtitle: "2026 showcase" },
                // Foreign/hallucinated block UUID must be silently stripped
                { blockId: "00000000-0000-4000-8000-000000000099", title: "Injected" },
              ],
              blockOrder: [blockB.id, blockA.id],
            }),
            180,
            120
          ),
      }
    );

    expect(preview.status).toBe("PREVIEW");
    expect(preview.diffEntries.length).toBeGreaterThanOrEqual(4);
    expect(preview.diffEntries.some((d) => d.after === "Injected")).toBe(false);

    // Live profile is still untouched while in PREVIEW
    const [stillOriginal] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, owner.profile.id))
      .limit(1);
    expect(stillOriginal.displayName).toBe(`Creator ai1`);

    // 5. 1-Click Apply mutates profile & blocks while keeping block URLs intact
    const applied = await applyAiEditSession(
      { workspaceId: owner.workspace.id, sessionId: preview.id },
      { db }
    );
    expect(applied.status).toBe("APPLIED");

    const [afterApply] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, owner.profile.id))
      .limit(1);
    expect(afterApply.displayName).toBe("Creator Editorial");
    expect(afterApply.bio).toBe("Design essays, workshops, and studio notes.");
    expect(afterApply.theme.fontPair).toBe("editorial");

    const blocksAfterApply = await db
      .select()
      .from(blocks)
      .where(eq(blocks.profileId, owner.profile.id))
      .orderBy(asc(blocks.orderKey));
    expect(blocksAfterApply.map((b) => b.id)).toEqual([blockB.id, blockA.id]);
    expect(blocksAfterApply[1].title).toBe("Selected Works");
    expect(blocksAfterApply[1].url).toBe("https://example.com/portfolio");

    // 6. 1-Click Undo restores exact pre-apply state
    const undone = await undoAiEditSession(
      { workspaceId: owner.workspace.id, sessionId: preview.id },
      { db }
    );
    expect(undone.status).toBe("UNDONE");

    const [afterUndo] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, owner.profile.id))
      .limit(1);
    expect(afterUndo.displayName).toBe(`Creator ai1`);
    expect(afterUndo.bio).toBe("Original creator bio");
    expect(afterUndo.theme.fontPair).toBe("jakarta");

    const blocksAfterUndo = await db
      .select()
      .from(blocks)
      .where(eq(blocks.profileId, owner.profile.id))
      .orderBy(asc(blocks.orderKey));
    expect(blocksAfterUndo.map((b) => b.id)).toEqual([blockA.id, blockB.id]);
    expect(blocksAfterUndo[0].title).toBe("Portfolio");

    // 7. Concurrent monthly token quota cap enforced atomically under FOR UPDATE
    const quotaOwner = await seedWorkspaceUser({ prefix: "ai1q" });
    enableMockAiEnv({
      AI_QUOTA_STARTER_MONTHLY_TOKENS: "1200",
      AI_EDITOR_MAX_TOKENS: "500",
    });

    const burst = await Promise.allSettled(
      Array.from({ length: 4 }, (_, idx) =>
        previewAiPageEdit(
          {
            workspaceId: quotaOwner.workspace.id,
            profileId: quotaOwner.profile.id,
            userId: quotaOwner.userId,
            prompt: `Edit attempt ${idx}`,
          },
          {
            db,
            skipRateLimit: true,
            fetcher: async () =>
              makeMockOpenAiResponse(
                JSON.stringify({
                  summary: `Bio polish ${idx}`,
                  bio: `Updated bio copy #${idx}`,
                }),
                400,
                300
              ),
          }
        )
      )
    );
    const succeeded = burst.filter((r) => r.status === "fulfilled").length;
    const rejected = burst.filter((r) => r.status === "rejected").length;
    expect(succeeded).toBe(1);
    expect(rejected).toBe(3);
  });

  it("sanitizes AI wordmark SVGs against XSS/XXE/external URLs, renders in Full mode only, and preserves AI settings across profile.update", async () => {
    const db = getDb();
    enableMockAiEnv();
    const owner = await seedWorkspaceUser({ prefix: "ai2" });

    // 1. Strict sanitizer rejects malicious SVGs
    const maliciousSvgs = [
      `<svg viewBox="0 0 320 72"><script>alert(1)</script><text x="10" y="40">Bad</text></svg>`,
      `<svg viewBox="0 0 320 72" onload="alert(1)"><text x="10" y="40">Bad</text></svg>`,
      `<svg viewBox="0 0 320 72"><foreignObject width="100" height="50"><div>xss</div></foreignObject></svg>`,
      `<svg viewBox="0 0 320 72"><a href="javascript:alert(1)"><text x="10" y="40">Click</text></a></svg>`,
      `<svg viewBox="0 0 320 72"><rect width="100" height="40" fill="url(https://evil.example/a.svg#g)"/></svg>`,
      `<svg viewBox="0 0 320 72"><use href="#x"/><rect width="10" height="10"/></svg>`,
      `<!DOCTYPE svg [<!ENTITY xxe "bad">]><svg viewBox="0 0 100 20"><text>hi</text></svg>`,
    ];
    for (const bad of maliciousSvgs) {
      expect(sanitizeWordmarkSvg(bad).ok).toBe(false);
    }

    // 2. Valid gradient SVG passes sanitization & preserves local #id gradient reference
    const validSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 72"><defs><linearGradient id="brandGrad" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="#111111"/><stop offset="100%" stop-color="#E11D48"/></linearGradient></defs><text x="160" y="46" text-anchor="middle" font-size="30" font-weight="700" fill="url(#brandGrad)">Studio Nova</text></svg>`;
    const gen = await generateAiWordmark(
      {
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        text: "Studio Nova",
        styleId: "clean_modern",
      },
      {
        db,
        skipRateLimit: true,
        fetcher: async () => makeMockOpenAiResponse(validSvg, 90, 110),
      }
    );
    expect(gen.svg).toContain('fill="url(#brandGrad)"');
    expect(gen.svg).toContain('role="img"');

    const saved = await saveProfileWordmark(
      {
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        wordmarkEnabled: true,
        wordmarkSvg: gen.svg,
      },
      { db }
    );
    expect(saved.wordmarkEnabled).toBe(true);
    expect(saved.wordmarkSvg).toContain("Studio Nova");

    // 3. profile.update does NOT wipe AI wordmark or allow injecting raw unsanitized SVG
    const ctx = await createTRPCContext({
      headers: new Headers(),
      userOverride: {
        id: owner.userId,
        email: owner.email,
        name: "AI Owner",
        emailVerified: true,
        role: "USER",
        timezone: "UTC",
        twoFactorEnabled: false,
      },
      workspaceIdOverride: owner.workspace.id,
      dbOverride: db,
    });
    const caller = createCaller(ctx);
    await caller.profile.update({
      profileId: owner.profile.id,
      settings: {
        showShareButton: false,
        showReportLink: true,
        wordmarkSvg: "<script>alert(1)</script>",
      },
    });

    const [reloaded] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, owner.profile.id))
      .limit(1);
    const reloadedSettings = migrateProfileSettings(reloaded.settings);
    expect(reloadedSettings.showShareButton).toBe(false);
    expect(reloadedSettings.wordmarkEnabled).toBe(true);
    expect(reloadedSettings.wordmarkSvg).toContain("Studio Nova");
    expect(reloadedSettings.wordmarkSvg).not.toContain("<script>");

    // 4. Public HTML renders wordmark in FULL mode and strips it in LITE mode
    const commonRender = {
      profile: {
        id: owner.profile.id,
        slug: owner.profile.slug,
        displayName: "Studio Nova",
        bio: "Creative studio",
        avatarUrl: null,
        theme: createDefaultTheme(),
        liteLinkIds: [],
        showShareButton: true,
        showReportLink: true,
        wordmarkSvg: reloadedSettings.wordmarkSvg,
      },
      blocks: [],
      appName: "Linklease",
      publicBaseUrl: "https://linklease.local",
      liteMaxLinks: 5,
      isNoindex: false,
    };
    const fullHtml = renderPublicBioHtml({ ...commonRender, mode: "FULL" });
    const liteHtml = renderPublicBioHtml({ ...commonRender, mode: "LITE" });
    expect(fullHtml).toContain('class="ll-wordmark"');
    expect(fullHtml).toContain("brandGrad");
    expect(liteHtml).not.toContain('class="ll-wordmark"');
    expect(liteHtml).not.toContain("brandGrad");
  });

  it("grounds Visitor AI Chat strictly on public blocks, preserves <10 KB public JS budget, and wires GDPR export, claim reversal, and session cleanup", async () => {
    const db = getDb();
    enableMockAiEnv();
    const owner = await seedWorkspaceUser({ prefix: "ai3", status: "PROMO" });
    const admin = await seedWorkspaceUser({ prefix: "ai3adm", role: "ADMIN" });

    // 1. Public bio JS budget check (< 10 KB even with ALL micro-scripts including Visitor AI Chat!)
    const maxInlineScript = buildPublicBioInlineScript({
      hasCountdown: true,
      hasTabs: true,
      hasPopup: true,
      hasForm: true,
      hasGates: true,
      hasAiChat: true,
    });
    expect(Buffer.byteLength(maxInlineScript, "utf8")).toBeLessThan(10_240);

    // Zero chat bytes emitted when opt-in chat is disabled
    const defaultHtml = renderPublicBioHtml({
      profile: {
        id: owner.profile.id,
        slug: owner.profile.slug,
        displayName: owner.profile.displayName,
        bio: owner.profile.bio,
        avatarUrl: null,
        theme: createDefaultTheme(),
        liteLinkIds: [],
        showShareButton: true,
        showReportLink: true,
        aiChat: { enabled: false },
      },
      blocks: [],
      mode: "FULL",
      appName: "Linklease",
      publicBaseUrl: "https://linklease.local",
      liteMaxLinks: 5,
      isNoindex: false,
    });
    expect(defaultHtml).not.toContain("data-ll-chat-dialog");

    const disabledBioRes = await renderBioResponseForSlug(owner.profile.slug, { db });
    expect(disabledBioRes.status).toBe(200);
    const disabledCsp = disabledBioRes.headers.get("Content-Security-Policy") ?? "";
    expect(disabledCsp).toContain("script-src 'unsafe-inline';");

    // 2. Seed public, gated, hidden, hidden-tab, and future-scheduled blocks to verify strict grounding isolation
    const [hiddenTab] = await db
      .insert(profileTabs)
      .values({
        profileId: owner.profile.id,
        slug: "secret-tab",
        label: "Private Drafts",
        orderKey: "000002",
        isDefault: false,
        isVisible: false,
      })
      .returning();

    await db.insert(blocks).values([
      {
        profileId: owner.profile.id,
        type: "LINK",
        title: "Public Podcast",
        url: "https://example.com/public-podcast",
        orderKey: "000001",
        data: { v: 1, openInNewTab: true, subtitle: "Weekly creator interviews" },
      },
      {
        profileId: owner.profile.id,
        type: "LINK",
        title: "VIP Vault",
        url: "https://secret.example.com/super-hidden-vip-url",
        orderKey: "000002",
        data: { v: 1, openInNewTab: true },
        gateConfig: { v: 1, type: "password", passwordHash: "scrypt$abcd$1234567890abcdef" },
      },
      {
        profileId: owner.profile.id,
        type: "LINK",
        title: "Hidden Draft Link",
        url: "https://secret.example.com/hidden-draft",
        orderKey: "000003",
        isHidden: true,
        data: { v: 1, openInNewTab: true },
      },
      {
        profileId: owner.profile.id,
        tabId: hiddenTab.id,
        type: "LINK",
        title: "Hidden Tab Link",
        url: "https://secret.example.com/hidden-tab-link",
        orderKey: "000004",
        data: { v: 1, openInNewTab: true },
      },
      {
        profileId: owner.profile.id,
        type: "LINK",
        title: "Future Launch",
        url: "https://secret.example.com/future-launch",
        orderKey: "000005",
        publishAt: new Date(Date.now() + 7 * DAY_MS),
        data: { v: 1, openInNewTab: true },
      },
    ]);

    // Before enabling chat -> 404
    const disabledResp = await handlePublicVisitorChat(
      new Request("https://linklease.local/api/public/chat/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "Hello?" }),
      }),
      owner.profile.id,
      { db, skipRateLimit: true }
    );
    expect(disabledResp.status).toBe(404);

    // Enable chat + save wordmark
    await updateProfileAiChatSettings(
      {
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        config: {
          enabled: true,
          greeting: "Hey there! Ask about my podcast.",
          instructions: "Keep answers short.",
          suggestedPrompts: ["Where is your podcast?"],
        },
      },
      { db }
    );
    await saveProfileWordmark(
      {
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        wordmarkEnabled: true,
        wordmarkSvg: `<svg viewBox="0 0 240 60"><text x="10" y="40" fill="#111111">Ai3</text></svg>`,
      },
      { db }
    );

    // Verify public HTML emits chat dialog when enabled in FULL mode
    const enabledHtml = renderPublicBioHtml({
      profile: {
        id: owner.profile.id,
        slug: owner.profile.slug,
        displayName: owner.profile.displayName,
        bio: owner.profile.bio,
        avatarUrl: null,
        theme: createDefaultTheme(),
        liteLinkIds: [],
        showShareButton: true,
        showReportLink: true,
        aiChat: { enabled: true, greeting: "Hey!", suggestedPrompts: ["Where is your podcast?"] },
      },
      blocks: [],
      mode: "FULL",
      appName: "Linklease",
      publicBaseUrl: "https://linklease.local",
      liteMaxLinks: 5,
      isNoindex: false,
    });
    expect(enabledHtml).toContain("data-ll-chat-dialog");
    expect(enabledHtml).toContain("Where is your podcast?");

    // Live HTTP bio response MUST allow 'self' scripts in CSP when Visitor AI Chat is enabled so /ll-chat.js loads
    const enabledBioRes = await renderBioResponseForSlug(owner.profile.slug, { db });
    expect(enabledBioRes.status).toBe(200);
    const enabledCsp = enabledBioRes.headers.get("Content-Security-Policy") ?? "";
    expect(enabledCsp).toContain("script-src 'unsafe-inline' 'self'");
    const enabledBody = await enabledBioRes.text();
    expect(enabledBody).toContain("/ll-chat.js");

    // Call Visitor AI Chat and verify exact grounding context sent to provider
    let capturedSystemPrompt = "";
    const chatResp = await handlePublicVisitorChat(
      new Request("https://linklease.local/api/public/chat/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "Where can I listen to your podcast?" }),
      }),
      owner.profile.id,
      {
        db,
        skipRateLimit: true,
        fetcher: async (_url, init) => {
          const parsedBody = JSON.parse(String(init?.body ?? "{}")) as {
            messages: Array<{ role: string; content: string }>;
          };
          capturedSystemPrompt = parsedBody.messages[0]?.content ?? "";
          return makeMockOpenAiResponse(
            "You can listen at https://example.com/public-podcast!",
            150,
            25
          );
        },
      }
    );

    expect(chatResp.status).toBe(200);
    expect(chatResp.headers.get("cache-control")).toBe("private, no-store");
    const chatJson = (await chatResp.json()) as { reply: string };
    expect(chatJson.reply).toContain("public-podcast");

    // Verify grounding privacy boundaries
    expect(capturedSystemPrompt).toContain("https://example.com/public-podcast");
    expect(capturedSystemPrompt).toContain("VIP Vault");
    expect(capturedSystemPrompt).not.toContain("super-hidden-vip-url");
    expect(capturedSystemPrompt).not.toContain("scrypt$");
    expect(capturedSystemPrompt).not.toContain("hidden-draft");
    expect(capturedSystemPrompt).not.toContain("hidden-tab-link");
    expect(capturedSystemPrompt).not.toContain("future-launch");
    expect(capturedSystemPrompt).not.toContain(owner.email);

    // Silent honeypot returns 200 without invoking LLM
    let llmCalledOnHoneypot = false;
    const hpResp = await handlePublicVisitorChat(
      new Request("https://linklease.local/api/public/chat/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "Spam bot", _hp: "bot-filled" }),
      }),
      owner.profile.id,
      {
        db,
        skipRateLimit: true,
        fetcher: async () => {
          llmCalledOnHoneypot = true;
          return makeMockOpenAiResponse("nope");
        },
      }
    );
    expect(hpResp.status).toBe(200);
    expect(llmCalledOnHoneypot).toBe(false);

    // 3. Seed an old & recent ai_edit_sessions row to verify GDPR export, cleanup pruning, and claim reversal
    const now = new Date();
    const expiredDate = new Date(
      now.getTime() - (getEnv().AI_EDIT_SESSION_RETENTION_DAYS + 5) * DAY_MS
    );
    const [oldSession] = await db
      .insert(aiEditSessions)
      .values({
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        createdByUserId: owner.userId,
        prompt: "Old edit",
        status: "APPLIED",
        summary: "Old summary",
        beforeSnapshot: { displayName: "A", bio: "", seo: {}, theme: {}, blocks: [] },
        proposedPatch: { summary: "Old summary" },
        diffEntries: [],
        model: "mock-ai-model-v1",
        createdAt: expiredDate,
        updatedAt: expiredDate,
      })
      .returning();
    const [recentSession] = await db
      .insert(aiEditSessions)
      .values({
        workspaceId: owner.workspace.id,
        profileId: owner.profile.id,
        createdByUserId: owner.userId,
        prompt: "Recent edit",
        status: "PREVIEW",
        summary: "Recent summary",
        beforeSnapshot: { displayName: "A", bio: "", seo: {}, theme: {}, blocks: [] },
        proposedPatch: { summary: "Recent summary" },
        diffEntries: [],
        model: "mock-ai-model-v1",
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    // GDPR export includes aiEditSessions & aiUsage
    const exported = await exportUserAccountData(db, owner.userId);
    expect(exported.bundle.aiEditSessions.length).toBeGreaterThanOrEqual(2);
    expect(exported.bundle.aiUsage.length).toBeGreaterThanOrEqual(1);

    // Maintenance cleanup prunes expired ai_edit_sessions while retaining recent ones
    const cleanup = await runMaintenanceCleanup({
      db,
      now,
      publicStorage: null,
      privateStorage: null,
    });
    expect(cleanup.expiredAiSessionsDeleted).toBeGreaterThanOrEqual(1);

    const remainingSessions = await db
      .select({ id: aiEditSessions.id })
      .from(aiEditSessions)
      .where(eq(aiEditSessions.profileId, owner.profile.id));
    expect(remainingSessions.map((s) => s.id)).not.toContain(oldSession.id);
    expect(remainingSessions.map((s) => s.id)).toContain(recentSession.id);

    // Claim reversal deletes profile-scoped ai_edit_sessions and strips wordmark/aiChat settings
    createdProfileIds.push(owner.profile.id);
    const [claim] = await db
      .insert(prospectClaims)
      .values({
        claimTokenHash: hashOpaqueToken(`ct-${uniqueTestId("ai3")}`),
        previewTokenHash: hashOpaqueToken(`pt-${uniqueTestId("ai3")}`),
        profileId: owner.profile.id,
        prospectSlug: owner.profile.slug,
        batchTag: "ai3-reversal",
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
      reason: "Verify AI Studio settings & sessions cleared on claim reversal",
      db,
      now,
    });

    const sessionsAfterReversal = await db
      .select({ id: aiEditSessions.id })
      .from(aiEditSessions)
      .where(eq(aiEditSessions.profileId, owner.profile.id));
    expect(sessionsAfterReversal).toHaveLength(0);

    const [reversedProfile] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, owner.profile.id))
      .limit(1);
    const reversedSettings = migrateProfileSettings(reversedProfile.settings);
    expect(reversedSettings.wordmarkSvg).toBeUndefined();
    expect(reversedSettings.wordmarkEnabled).toBeUndefined();
    expect(reversedSettings.aiChat).toBeUndefined();

    // Ensure aiUsageLedger rows clean up via workspace cascade when users delete
    const usageRows = await db
      .select({ id: aiUsageLedger.id })
      .from(aiUsageLedger)
      .where(eq(aiUsageLedger.workspaceId, owner.workspace.id));
    expect(usageRows.length).toBeGreaterThanOrEqual(1);
  });
});
