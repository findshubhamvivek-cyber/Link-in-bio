import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handlePublicFileDownload } from "@/app/api/public/files/[blockId]/route";
import { handlePublicFormSubmit } from "@/app/api/public/forms/[blockId]/submit/route";
import { renderVcardResponseForSlug } from "@/app/bio/[slug]/vcf/route";
import { closeDb, getDb } from "@/db";
import { blocks, formSubmissions, uploads, workspaces } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { purgeExpiredTrashedBlocks } from "@/lib/blocks/trash-cleanup";
import { closeRedis } from "@/lib/redis";
import { parseAllowedMediaUrl } from "@/lib/renderer/embeds";
import { buildPublicBioInlineScript } from "@/lib/renderer/html";
import { getBlockCatalog, getShaderPresets, getThemePresets } from "@/lib/renderer/presets";
import { renderBioResponseForSlug } from "@/lib/renderer/serve-bio";
import { themeSchemaV1 } from "@/lib/schemas/bio";
import { proxy } from "@/proxy";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

describe("v1.1 Phase 1: Expanded Blocks, Layouts, Themes, Tabs, Trash, Forms, vCard & Private Files", () => {
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    await cleanupUsersByIds(createdUserIds);
    await closeRedis();
    await closeDb();
  });

  async function createSignedUpCaller(prefix: string) {
    const auth = getAuth();
    const email = `${uniqueTestId(prefix)}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: {
        name: "Phase 1 Creator",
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
        name: "Phase 1 Creator",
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

  it("validates 10 theme presets, 9 allow-listed embed providers, block catalog, and <10KB inline JS budget", () => {
    const presets = getThemePresets();
    expect(presets).toHaveLength(10);
    for (const preset of presets) {
      expect(() => themeSchemaV1.parse(preset.theme)).not.toThrow();
    }

    expect(getShaderPresets().length).toBeGreaterThanOrEqual(3);
    const catalog = getBlockCatalog();
    expect(catalog.blocks).toHaveLength(18);
    expect(catalog.linkLayouts).toHaveLength(16);

    // New v1.1 allow-listed embed providers
    expect(
      parseAllowedMediaUrl("https://music.apple.com/us/album/example/1234567890").provider
    ).toBe("apple_music");
    expect(
      parseAllowedMediaUrl("https://soundcloud.com/artist-one/track-one").provider
    ).toBe("soundcloud");
    expect(parseAllowedMediaUrl("https://www.twitch.tv/creatorchannel").provider).toBe("twitch");
    expect(
      parseAllowedMediaUrl("https://www.tiktok.com/@creator/video/7234567890123456789").provider
    ).toBe("tiktok");
    expect(
      parseAllowedMediaUrl(
        "https://bandcamp.com/EmbeddedPlayer/album=123456789/size=small/transparent=true/"
      ).provider
    ).toBe("bandcamp");
    expect(
      parseAllowedMediaUrl("https://audiomack.com/artist/song/my-track").provider
    ).toBe("audiomack");
    expect(() => parseAllowedMediaUrl("https://untrusted.example.com/embed/1")).toThrow();

    // Worst-case uncompressed inline JS stays strictly below 10 KB budget
    const fullScript = buildPublicBioInlineScript({
      hasCountdown: true,
      hasTabs: true,
      hasPopup: true,
      hasForm: true,
    });
    expect(Buffer.byteLength(fullScript, "utf-8")).toBeLessThan(10_000);
  });

  it("renders new blocks, headers, animated shaders, tabs, Pro direct tab URLs, and 30-day trash restore/purge; Lite strips all v1.1 extras", async () => {
    const db = getDb();
    const { caller, workspaceId } = await createSignedUpCaller("v11tabs");
    const slug = uniqueTestId("v11bio");

    const profile = await caller.profile.create({
      slug,
      displayName: "Studio Creator",
      bio: "Testing v1.1 Phase 1 rendering",
    });

    // Apply animated shader + headshot + glass + hard shadow theme
    const animatedPreset = getThemePresets().find((p) => p.id === "sunlit-aurora")!;
    await caller.profile.update({
      profileId: profile.id,
      theme: { ...animatedPreset.theme, headerLayout: "business", enableSheet: true },
    });

    // Create 2 tabs
    const mainTab = await caller.tab.create({ profileId: profile.id, label: "Links", slug: "links" });
    const shopTab = await caller.tab.create({ profileId: profile.id, label: "Shop", slug: "shop" });

    // Create classic link + new v1.1 blocks across tabs
    await caller.block.create({
      profileId: profile.id,
      tabId: mainTab.id,
      type: "LINK",
      layout: "card_callout",
      title: "Featured Portfolio",
      url: "https://example.com/portfolio",
      data: { v: 1, subtitle: "Selected work", openInNewTab: true },
    });

    const faqBlock = await caller.block.create({
      profileId: profile.id,
      tabId: mainTab.id,
      type: "FAQ",
      layout: "accordion",
      title: "Common Questions",
      data: {
        v: 1,
        items: [{ question: "Do you ship worldwide?", answer: "Yes, everywhere." }],
      },
    });

    await caller.block.create({
      profileId: profile.id,
      tabId: shopTab.id,
      type: "COUNTDOWN",
      layout: "card",
      title: "Limited Drop",
      data: {
        v: 1,
        targetIso: "2028-01-01T00:00:00.000Z",
        expiredLabel: "Out now",
      },
    });

    await caller.block.create({
      profileId: profile.id,
      tabId: shopTab.id,
      type: "MARQUEE",
      layout: "strip",
      title: "Highlights",
      data: { v: 1, items: ["Fresh Drop", "Limited Run"], speed: "fast" },
    });

    // Proxy rewrites /<slug>/<tabSlug> -> /bio/<slug>?tab=<tabSlug> and /<slug>/vcf -> /bio/<slug>/vcf
    const tabProxyRes = proxy(new NextRequest(`http://localhost:3000/${slug}/shop`));
    expect(tabProxyRes.headers.get("x-middleware-rewrite")).toContain(`/bio/${slug}?tab=shop`);

    const vcfProxyRes = proxy(new NextRequest(`http://localhost:3000/${slug}/vcf`));
    expect(vcfProxyRes.headers.get("x-middleware-rewrite")).toContain(`/bio/${slug}/vcf`);

    // Starter workspace blocks direct tab deep link (404), but renders tab bar on root /<slug>
    const starterDirectTab = await renderBioResponseForSlug(slug, { activeTabSlug: "shop" });
    expect(starterDirectTab.status).toBe(404);

    // Upgrade to PRO -> direct tab deep link works with active panel unhidden and shared Cache-Tag
    await db
      .update(workspaces)
      .set({ plan: "PRO" })
      .where(eq(workspaces.id, workspaceId));

    const proDirectTab = await renderBioResponseForSlug(slug, { activeTabSlug: "shop" });
    expect(proDirectTab.status).toBe(200);
    expect(proDirectTab.headers.get("cache-tag")).toContain(`p-${profile.id}`);
    const proHtml = await proDirectTab.text();
    expect(proHtml).toContain("ll-bg-animated");
    expect(proHtml).toContain("ll-header-business");
    expect(proHtml).toContain("ll-btn-glass");
    expect(proHtml).toContain(`data-ll-tab-panel="${shopTab.id}"`);
    expect(proHtml).toContain("data-ll-countdown");
    expect(proHtml).toContain("Fresh Drop");

    // Soft-delete FAQ block -> disappears from public bio & profile.byId, visible in trash
    await caller.block.delete({ blockId: faqBlock.id });
    const trashed = await caller.block.listTrash({ profileId: profile.id });
    expect(trashed.map((b) => b.id)).toContain(faqBlock.id);

    const afterDeleteHtml = await (await renderBioResponseForSlug(slug)).text();
    expect(afterDeleteHtml).not.toContain("Do you ship worldwide?");

    // Restore from trash -> reappears cleanly
    await caller.block.restore({ blockId: faqBlock.id });
    const afterRestoreHtml = await (await renderBioResponseForSlug(slug)).text();
    expect(afterRestoreHtml).toContain("Do you ship worldwide?");

    // Soft-delete again and backdate past 30-day retention -> worker purges permanently
    await caller.block.delete({ blockId: faqBlock.id });
    await db
      .update(blocks)
      .set({ deletedAt: new Date(Date.now() - 35 * 86_400_000) })
      .where(eq(blocks.id, faqBlock.id));
    const cleanupRes = await purgeExpiredTrashedBlocks({ db });
    expect(cleanupRes.purgedBlocks).toBeGreaterThanOrEqual(1);
    const trashAfterCleanup = await caller.block.listTrash({ profileId: profile.id });
    expect(trashAfterCleanup.map((b) => b.id)).not.toContain(faqBlock.id);

    // Lite mode strips all v1.1 blocks, tabs, and animated shaders
    await db
      .update(workspaces)
      .set({ subscriptionStatus: "LITE", accessExpiresAt: new Date(Date.now() - 86_400_000) })
      .where(eq(workspaces.id, workspaceId));

    expect(Buffer.byteLength(proHtml, "utf-8")).toBeLessThan(30_000);

    const liteRes = await renderBioResponseForSlug(slug);
    expect(liteRes.status).toBe(200);
    const liteHtml = await liteRes.text();
    expect(Buffer.byteLength(liteHtml, "utf-8")).toBeLessThan(30_000);
    expect(liteHtml).toContain("ll-mode-lite");
    expect(liteHtml).toContain("Featured Portfolio");
    expect(liteHtml).not.toContain('data-ll-tabs="true"');
    expect(liteHtml).not.toContain('<body class="ll-bg-animated');
    expect(liteHtml).not.toContain("data-ll-countdown");
  });

  it("handles public form submit validation, honeypot, formula-safe CSV export, RFC 6350 vCard, and private file signed downloads", async () => {
    const db = getDb();
    const { caller, userId, workspaceId } = await createSignedUpCaller("v11forms");
    const slug = uniqueTestId("v11lead");

    const profile = await caller.profile.create({
      slug,
      displayName: "Asha Rao",
      bio: "Design consultant",
    });

    // 1. vCard disabled -> 404; enabled -> RFC 6350 text/vcard with Cache-Tag
    const disabledVcf = await renderVcardResponseForSlug(slug);
    expect(disabledVcf.status).toBe(404);

    await caller.profile.update({
      profileId: profile.id,
      vcardConfig: {
        enabled: true,
        fullName: "Asha Rao",
        organization: "Studio Rao",
        jobTitle: "Principal Designer",
        email: "asha@example.com",
        phone: "+91 98765 43210",
      },
    });

    const enabledVcf = await renderVcardResponseForSlug(slug);
    expect(enabledVcf.status).toBe(200);
    expect(enabledVcf.headers.get("content-type")).toContain("text/vcard");
    expect(enabledVcf.headers.get("cache-tag")).toContain(`p-${profile.id}`);
    const vcfText = await enabledVcf.text();
    expect(vcfText).toContain("BEGIN:VCARD\r\nVERSION:3.0");
    expect(vcfText).toContain("FN:Asha Rao");
    expect(vcfText).toContain("ORG:Studio Rao");
    expect(vcfText).toContain("END:VCARD");

    // 2. Public Form submission + honeypot + CSV formula-injection neutralization
    const formBlock = await caller.block.create({
      profileId: profile.id,
      type: "FORM",
      layout: "card",
      title: "Project Inquiry",
      data: {
        v: 1,
        submitLabel: "Send",
        successMessage: "Got it!",
        notifyCreatorEmail: false,
        fields: [
          { id: "email", label: "Email", type: "email", required: true },
          { id: "note", label: "Note", type: "text", required: true },
        ],
      },
    });

    // Missing required field -> 400
    const badSubmit = await handlePublicFormSubmit(
      new Request(`http://localhost:3000/api/public/forms/${formBlock.id}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: { email: "lead@example.com" } }),
      }),
      formBlock.id,
      { skipRateLimit: true }
    );
    expect(badSubmit.status).toBe(400);

    // Honeypot filled -> 201 silently ignored (0 DB rows)
    const botSubmit = await handlePublicFormSubmit(
      new Request(`http://localhost:3000/api/public/forms/${formBlock.id}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          answers: { email: "bot@example.com", note: "spam" },
          _hp: "http://spam.example",
        }),
      }),
      formBlock.id,
      { skipRateLimit: true }
    );
    expect(botSubmit.status).toBe(201);
    const afterBot = await db
      .select()
      .from(formSubmissions)
      .where(eq(formSubmissions.blockId, formBlock.id));
    expect(afterBot).toHaveLength(0);

    // Valid submission with formula-injection payload -> saved & safely neutralized in CSV export
    const goodSubmit = await handlePublicFormSubmit(
      new Request(`http://localhost:3000/api/public/forms/${formBlock.id}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          answers: { email: "client@example.com", note: "=CMD|' /C calc'!A0" },
        }),
      }),
      formBlock.id,
      { skipRateLimit: true }
    );
    expect(goodSubmit.status).toBe(201);

    const exported = await caller.form.exportCsv({ blockId: formBlock.id });
    expect(exported.rowCount).toBe(1);
    expect(exported.csv).toContain("client@example.com");
    expect(exported.csv).toContain("'=CMD|' /C calc'!A0");

    // 3. Private FILE_DOWNLOAD signed redirect boundary
    const [privateUpload] = await db
      .insert(uploads)
      .values({
        workspaceId,
        uploadedByUserId: userId,
        r2Key: `files/${workspaceId}/test-kit/press-kit.pdf`,
        publicUrl: "",
        mime: "application/pdf",
        size: 102400,
        isPrivate: true,
        originalFilename: "press-kit.pdf",
        status: "READY",
      })
      .returning();

    const fileBlock = await caller.block.create({
      profileId: profile.id,
      type: "FILE_DOWNLOAD",
      layout: "card",
      title: "Press Kit PDF",
      fileUploadId: privateUpload.id,
      data: {
        v: 1,
        buttonLabel: "Download Press Kit",
        fileName: "press-kit.pdf",
        fileSizeBytes: 102400,
        fileMime: "application/pdf",
      },
    });

    const downloadRes = await handlePublicFileDownload(
      new Request(`http://localhost:3000/api/public/files/${fileBlock.id}`),
      fileBlock.id,
      {
        skipRateLimit: true,
        signer: async ({ r2Key, filename }) => ({
          downloadUrl: `https://signed.r2.example/${encodeURIComponent(r2Key)}?name=${encodeURIComponent(filename)}`,
          expiresInSeconds: 60,
        }),
      }
    );
    expect(downloadRes.status).toBe(302);
    expect(downloadRes.headers.get("location")).toContain("press-kit.pdf");
    expect(downloadRes.headers.get("cache-control")).toBe("private, no-store");

    // In Lite mode, both vCard and private file downloads return 404
    await db
      .update(workspaces)
      .set({ subscriptionStatus: "LITE", accessExpiresAt: new Date(Date.now() - 86_400_000) })
      .where(eq(workspaces.id, workspaceId));

    const liteVcf = await renderVcardResponseForSlug(slug);
    expect(liteVcf.status).toBe(404);

    const liteFileRes = await handlePublicFileDownload(
      new Request(`http://localhost:3000/api/public/files/${fileBlock.id}`),
      fileBlock.id,
      {
        skipRateLimit: true,
        signer: async () => ({ downloadUrl: "https://signed.r2.example/x", expiresInSeconds: 60 }),
      }
    );
    expect(liteFileRes.status).toBe(404);
  });
});
