import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handlePublicFileDownload } from "@/app/api/public/files/[blockId]/route";
import { handlePublicFormSubmit } from "@/app/api/public/forms/[blockId]/submit/route";
import { getEnv } from "@/config/env";
import { closeDb, getDb } from "@/db";
import { formSubmissions, uploads, workspaces } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { exportUserAccountData } from "@/lib/compliance/hard-delete";
import { handlePublicGateUnlock } from "@/lib/gates/unlock";
import { closeRedis, getQueueRedis } from "@/lib/redis";
import { buildPublicBioInlineScript } from "@/lib/renderer/html";
import { renderBioResponseForSlug } from "@/lib/renderer/serve-bio";
import {
  buildScheduleJobId,
  processSchedulePurgeJob,
  reconcileRecentlyTriggeredSchedules,
  removeBlockSchedulePurgeJobs,
} from "@/lib/scheduling/schedule-purge";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { closeQueues, getSchedulePurgeQueue } from "@/worker/queues";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

describe("v1.1 Phase 2: Block Scheduling & Server-Verified Content Gates", () => {
  const createdUserIds: string[] = [];
  const createdBlockIdsForJobCleanup: string[] = [];

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    for (const blockId of createdBlockIdsForJobCleanup) {
      await removeBlockSchedulePurgeJobs(blockId);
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
        name: "Phase 2 Creator",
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
        name: "Phase 2 Creator",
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

  it("enforces block schedule windows, manages BullMQ delayed purge jobs, reconciles crossed windows, and excludes scheduled blocks in Lite mode", async () => {
    const db = getDb();
    const queue = getSchedulePurgeQueue();
    const queueRedis = getQueueRedis();
    const { caller, workspaceId } = await createSignedUpCaller("v11sched");
    const slug = uniqueTestId("v11sched");

    const profile = await caller.profile.create({
      slug,
      displayName: "Schedule Creator",
      bio: "Testing timed block windows",
    });

    const baseNow = new Date();
    const publishAt = new Date(baseNow.getTime() + 60 * 60 * 1000); // +1h
    const unpublishAt = new Date(baseNow.getTime() + 2 * 60 * 60 * 1000); // +2h

    // Reject invalid schedule where unpublishAt <= publishAt
    await expect(
      caller.block.create({
        profileId: profile.id,
        type: "LINK",
        layout: "button",
        title: "Invalid Window",
        url: "https://example.com/invalid-window",
        data: { v: 1, openInNewTab: true },
        publishAt: unpublishAt.toISOString(),
        unpublishAt: publishAt.toISOString(),
      })
    ).rejects.toThrow(/after publish time/i);

    // Create evergreen link + scheduled link + scheduled form
    await caller.block.create({
      profileId: profile.id,
      type: "LINK",
      layout: "button",
      title: "Evergreen Link",
      url: "https://example.com/always-live",
      data: { v: 1, openInNewTab: true },
    });

    const scheduledLink = await caller.block.create({
      profileId: profile.id,
      type: "LINK",
      layout: "button",
      title: "Flash Drop Link",
      url: "https://example.com/flash-drop-2026",
      data: { v: 1, openInNewTab: true },
      publishAt: publishAt.toISOString(),
      unpublishAt: unpublishAt.toISOString(),
    });
    createdBlockIdsForJobCleanup.push(scheduledLink.id);

    const scheduledForm = await caller.block.create({
      profileId: profile.id,
      type: "FORM",
      layout: "card",
      title: "Timed Waitlist",
      data: {
        v: 1,
        submitLabel: "Join",
        successMessage: "Added!",
        notifyCreatorEmail: false,
        fields: [{ id: "email", label: "Email", type: "email", required: true }],
      },
      publishAt: publishAt.toISOString(),
      unpublishAt: unpublishAt.toISOString(),
    });
    createdBlockIdsForJobCleanup.push(scheduledForm.id);

    // Verify deterministic hyphenated BullMQ delayed jobs exist
    const pubJobId = buildScheduleJobId(scheduledLink.id, "publish");
    const unpubJobId = buildScheduleJobId(scheduledLink.id, "unpublish");
    expect(pubJobId).not.toContain(":");
    expect(unpubJobId).not.toContain(":");
    expect(await queue.getJob(pubJobId)).toBeTruthy();
    expect(await queue.getJob(unpubJobId)).toBeTruthy();

    // Before publishAt: scheduled link & form are hidden; form submit returns 404
    const beforeRes = await renderBioResponseForSlug(slug, { db, now: baseNow });
    const beforeHtml = await beforeRes.text();
    expect(beforeHtml).toContain("Evergreen Link");
    expect(beforeHtml).not.toContain("Flash Drop Link");
    expect(beforeHtml).not.toContain("Timed Waitlist");

    const formBeforeRes = await handlePublicFormSubmit(
      new Request(`http://localhost:3000/api/public/forms/${scheduledForm.id}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: { email: "early@example.com" } }),
      }),
      scheduledForm.id,
      { db, now: baseNow, skipRateLimit: true }
    );
    expect(formBeforeRes.status).toBe(404);

    // Inside [publishAt, unpublishAt): both visible; form submit succeeds with 201
    const duringNow = new Date(publishAt.getTime() + 30 * 60 * 1000);
    const duringRes = await renderBioResponseForSlug(slug, { db, now: duringNow });
    const duringHtml = await duringRes.text();
    expect(duringHtml).toContain("Evergreen Link");
    expect(duringHtml).toContain("Flash Drop Link");
    expect(duringHtml).toContain("Timed Waitlist");

    const formDuringRes = await handlePublicFormSubmit(
      new Request(`http://localhost:3000/api/public/forms/${scheduledForm.id}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: { email: "ontime@example.com" } }),
      }),
      scheduledForm.id,
      { db, now: duringNow, skipRateLimit: true }
    );
    expect(formDuringRes.status).toBe(201);

    // At/after unpublishAt: both hidden again; form submit returns 404
    const afterNow = new Date(unpublishAt.getTime() + 60 * 1000);
    const afterRes = await renderBioResponseForSlug(slug, { db, now: afterNow });
    const afterHtml = await afterRes.text();
    expect(afterHtml).toContain("Evergreen Link");
    expect(afterHtml).not.toContain("Flash Drop Link");
    expect(afterHtml).not.toContain("Timed Waitlist");

    const formAfterRes = await handlePublicFormSubmit(
      new Request(`http://localhost:3000/api/public/forms/${scheduledForm.id}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: { email: "late@example.com" } }),
      }),
      scheduledForm.id,
      { db, now: afterNow, skipRateLimit: true }
    );
    expect(formAfterRes.status).toBe(404);

    // Delayed purge processor + safety-net reconciler mark FULL profile dirty
    const testDirtyKey = `ll:test-dirty:${uniqueTestId("sched")}`;
    try {
      const purgeResult = await processSchedulePurgeJob(
        {
          profileId: profile.id,
          slug: profile.slug,
          blockId: scheduledLink.id,
          edge: "publish",
        },
        { db, now: duringNow, redisKey: testDirtyKey }
      );
      expect(purgeResult.purged).toBe(true);
      const dirtyTags1 = await queueRedis.smembers(testDirtyKey);
      expect(dirtyTags1).toContain(`p-${profile.id}`);
      await queueRedis.del(testDirtyKey);

      const reconcileNow = new Date(publishAt.getTime() + 60 * 1000);
      const reconcileResult = await reconcileRecentlyTriggeredSchedules({
        db,
        now: reconcileNow,
        lookbackSeconds: 300,
        redisKey: testDirtyKey,
      });
      expect(reconcileResult.reconciledProfiles).toBeGreaterThanOrEqual(1);
      const dirtyTags2 = await queueRedis.smembers(testDirtyKey);
      expect(dirtyTags2).toContain(`p-${profile.id}`);
    } finally {
      await queueRedis.del(testDirtyKey);
    }

    // Lite mode excludes scheduled blocks even inside active window & skips purge jobs
    const expiredAt = new Date(duringNow.getTime() - 2 * 24 * 60 * 60 * 1000);
    await db
      .update(workspaces)
      .set({ accessExpiresAt: expiredAt, subscriptionStatus: "LITE" })
      .where(eq(workspaces.id, workspaceId));

    const liteRes = await renderBioResponseForSlug(slug, { db, now: duringNow });
    const liteHtml = await liteRes.text();
    expect(liteHtml).toContain("Evergreen Link");
    expect(liteHtml).not.toContain("Flash Drop Link");

    const litePurge = await processSchedulePurgeJob(
      {
        profileId: profile.id,
        slug: profile.slug,
        blockId: scheduledLink.id,
        edge: "publish",
      },
      { db, now: duringNow }
    );
    expect(litePurge).toEqual({ purged: false, reason: "workspace_not_full" });

    // Restore FULL access -> soft-delete removes delayed jobs; restore re-syncs them
    const futureAccess = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await db
      .update(workspaces)
      .set({ accessExpiresAt: futureAccess, subscriptionStatus: "ACTIVE" })
      .where(eq(workspaces.id, workspaceId));

    await caller.block.delete({ blockId: scheduledLink.id });
    expect(await queue.getJob(pubJobId)).toBeUndefined();
    expect(await queue.getJob(unpubJobId)).toBeUndefined();

    await caller.block.restore({ blockId: scheduledLink.id });
    expect(await queue.getJob(pubJobId)).toBeTruthy();
    expect(await queue.getJob(unpubJobId)).toBeTruthy();
  });

  it("enforces server-verified content gates with zero HTML leakage, blocks direct file bypass, rate-limits brute force, captures leads, and stays under JS/HTML budgets", async () => {
    const db = getDb();
    const env = getEnv();
    const { userId, caller, workspaceId } = await createSignedUpCaller("v11gates");
    const slug = uniqueTestId("v11gates");

    const profile = await caller.profile.create({
      slug,
      displayName: "Gated Creator",
      bio: "Testing zero-leak content gates",
    });

    // Reject gates on non-gateable block types (e.g., TEXT)
    await expect(
      caller.block.create({
        profileId: profile.id,
        type: "TEXT",
        layout: "card",
        title: "Note",
        data: { v: 1, body: "Plain text", align: "left" },
        gateConfig: { type: "confirmation", confirmLabel: "Ok" },
      })
    ).rejects.toThrow(/Link and File Download/i);

    // 1. Password-gated link
    const passwordUrl = "https://example.com/secret-vip-vault-99";
    const pwBlock = await caller.block.create({
      profileId: profile.id,
      type: "LINK",
      layout: "button",
      title: "VIP Vault",
      url: passwordUrl,
      data: { v: 1, openInNewTab: true },
      gateConfig: {
        type: "password",
        password: "OpenSesame42",
        hint: "Classic magic phrase",
      },
    });
    expect(pwBlock.gate).toEqual({
      type: "password",
      hasPassword: true,
      hint: "Classic magic phrase",
    });
    expect(JSON.stringify(pwBlock)).not.toContain("scrypt$");
    expect(JSON.stringify(pwBlock)).not.toContain("OpenSesame42");

    // Updating hint without resending password must preserve existing passwordHash
    const updatedPw = await caller.block.update({
      blockId: pwBlock.id,
      gateConfig: { type: "password", hint: "Updated magic hint" },
    });
    expect(updatedPw.gate?.hasPassword).toBe(true);
    expect(updatedPw.gate?.hint).toBe("Updated magic hint");

    // 2. Age-gated link
    const ageUrl = "https://example.com/age-21-offer";
    const ageBlock = await caller.block.create({
      profileId: profile.id,
      type: "LINK",
      layout: "button",
      title: "Craft Spirits Club",
      url: ageUrl,
      data: { v: 1, openInNewTab: true },
      gateConfig: { type: "age", minAge: 21 },
    });

    // 3. Confirmation-gated link
    const confirmUrl = "https://example.com/confirm-sensitive-77";
    const confirmBlock = await caller.block.create({
      profileId: profile.id,
      type: "LINK",
      layout: "button",
      title: "Behind the Scenes",
      url: confirmUrl,
      data: { v: 1, openInNewTab: true },
      gateConfig: { type: "confirmation", confirmLabel: "I want to view this preview" },
    });

    // 4. Lead-capture gated link
    const leadUrl = "https://example.com/lead-playbook-88";
    const leadBlock = await caller.block.create({
      profileId: profile.id,
      type: "LINK",
      layout: "button",
      title: "Creator Playbook",
      url: leadUrl,
      data: { v: 1, openInNewTab: true },
      gateConfig: {
        type: "lead",
        leadPrompt: "Drop your email for instant access",
        requireName: true,
      },
    });

    // 5. Password-gated private FILE_DOWNLOAD
    const [privateUpload] = await db
      .insert(uploads)
      .values({
        workspaceId,
        uploadedByUserId: userId,
        r2Key: `private/${workspaceId}/${uniqueTestId("guide")}.pdf`,
        publicUrl: "",
        isPrivate: true,
        originalFilename: "vip-blueprint.pdf",
        mime: "application/pdf",
        size: 84_000,
        status: "READY",
      })
      .returning();

    const gatedFileBlock = await caller.block.create({
      profileId: profile.id,
      type: "FILE_DOWNLOAD",
      layout: "card",
      title: "VIP Blueprint PDF",
      fileUploadId: privateUpload.id,
      data: {
        v: 1,
        buttonLabel: "Download PDF",
        fileName: "vip-blueprint.pdf",
        fileSizeBytes: 84_000,
      },
      gateConfig: { type: "password", password: "FileKey99" },
    });

    // Public un-gated evergreen link for Lite mode contrast
    await caller.block.create({
      profileId: profile.id,
      type: "LINK",
      layout: "button",
      title: "Public Homepage",
      url: "https://example.com/public-home",
      data: { v: 1, openInNewTab: true },
    });

    // Verify profile.byId, block.list, and account export NEVER expose passwordHash
    const [studioProfile, blockList, exportResult] = await Promise.all([
      caller.profile.byId({ profileId: profile.id }),
      caller.block.list({ profileId: profile.id }),
      exportUserAccountData(db, userId),
    ]);
    for (const payload of [studioProfile, blockList, exportResult.bundle]) {
      const raw = JSON.stringify(payload);
      expect(raw).not.toContain("scrypt$");
      expect(raw).not.toContain("OpenSesame42");
      expect(raw).not.toContain("FileKey99");
    }

    // Verify FULL public HTML leaks ZERO gated destinations, ZERO private file routes, ZERO hashes
    const fullRes = await renderBioResponseForSlug(slug, { db });
    expect(fullRes.status).toBe(200);
    const fullHtml = await fullRes.text();
    expect(Buffer.byteLength(fullHtml, "utf-8")).toBeLessThan(30_000);
    expect(fullHtml).toContain('data-ll-gate-dialog="true"');
    expect(fullHtml).toContain(`data-ll-gate-block="${pwBlock.id}"`);
    expect(fullHtml).toContain(`data-ll-gate-block="${gatedFileBlock.id}"`);
    expect(fullHtml).toContain("Public Homepage");
    expect(fullHtml).not.toContain(passwordUrl);
    expect(fullHtml).not.toContain(ageUrl);
    expect(fullHtml).not.toContain(confirmUrl);
    expect(fullHtml).not.toContain(leadUrl);
    expect(fullHtml).not.toContain(`/api/public/files/${gatedFileBlock.id}`);
    expect(fullHtml).not.toContain("scrypt$");
    expect(fullHtml).not.toContain("OpenSesame42");

    // Verify worst-case inline JS (all v1.1 features + gates) stays strictly under 10 KB
    const worstCaseScript = buildPublicBioInlineScript({
      hasCountdown: true,
      hasTabs: true,
      hasPopup: true,
      hasForm: true,
      hasGates: true,
    });
    expect(Buffer.byteLength(worstCaseScript, "utf-8")).toBeLessThan(10_000);

    // Verify direct file download endpoint rejects gated file with 403 (no bypass!)
    const directFileRes = await handlePublicFileDownload(
      new Request(`http://localhost:3000/api/public/files/${gatedFileBlock.id}`),
      gatedFileBlock.id,
      {
        db,
        skipRateLimit: true,
        signer: async () => ({
          downloadUrl: "https://signed.r2.test/should-never-issue",
          expiresInSeconds: 60,
        }),
      }
    );
    expect(directFileRes.status).toBe(403);

    // Helper to call POST /api/public/unlock
    const unlockReq = (
      body: Record<string, unknown>,
      opts: { ip?: string; skipRateLimit?: boolean; now?: Date } = {}
    ) =>
      handlePublicGateUnlock(
        new Request("http://localhost:3000/api/public/unlock", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": opts.ip ?? "203.0.113.10",
          },
          body: JSON.stringify(body),
        }),
        {
          db,
          now: opts.now,
          skipRateLimit: opts.skipRateLimit ?? true,
          signer: async ({ filename }) => ({
            downloadUrl: `https://signed.r2.test/${encodeURIComponent(filename)}?sig=ok`,
            expiresInSeconds: 60,
          }),
        }
      );

    // Password gate: wrong -> 403, right (preserved hash) -> 200
    const badPwRes = await unlockReq({ blockId: pwBlock.id, password: "wrong" });
    expect(badPwRes.status).toBe(403);
    const okPwRes = await unlockReq({ blockId: pwBlock.id, password: "OpenSesame42" });
    expect(okPwRes.status).toBe(200);
    expect(await okPwRes.json()).toEqual({
      unlocked: true,
      destinationUrl: passwordUrl,
      isDownload: false,
    });

    // Age gate: underage -> 403, adult -> 200
    const evalDate = new Date("2026-12-23T12:00:00.000Z");
    const youngRes = await unlockReq(
      { blockId: ageBlock.id, dob: "2010-05-01" },
      { now: evalDate }
    );
    expect(youngRes.status).toBe(403);
    const adultRes = await unlockReq(
      { blockId: ageBlock.id, dob: "2000-05-01" },
      { now: evalDate }
    );
    expect(adultRes.status).toBe(200);
    expect(await adultRes.json()).toEqual({
      unlocked: true,
      destinationUrl: ageUrl,
      isDownload: false,
    });

    // Confirmation gate: false -> 403, true -> 200
    expect(
      (await unlockReq({ blockId: confirmBlock.id, confirmed: false })).status
    ).toBe(403);
    const okConfirmRes = await unlockReq({ blockId: confirmBlock.id, confirmed: true });
    expect(okConfirmRes.status).toBe(200);
    expect(await okConfirmRes.json()).toEqual({
      unlocked: true,
      destinationUrl: confirmUrl,
      isDownload: false,
    });

    // Lead gate: missing required name -> 400; valid -> 200 + persisted LEAD_GATE row + CSV export
    expect(
      (await unlockReq({ blockId: leadBlock.id, email: "fan@example.com" })).status
    ).toBe(400);
    const okLeadRes = await unlockReq({
      blockId: leadBlock.id,
      email: "fan@example.com",
      name: "Aarav",
    });
    expect(okLeadRes.status).toBe(200);
    expect(await okLeadRes.json()).toEqual({
      unlocked: true,
      destinationUrl: leadUrl,
      isDownload: false,
    });

    const leadRows = await db
      .select()
      .from(formSubmissions)
      .where(eq(formSubmissions.blockId, leadBlock.id));
    expect(leadRows).toHaveLength(1);
    expect(leadRows[0].sourceType).toBe("LEAD_GATE");
    expect(leadRows[0].email).toBe("fan@example.com");

    const exportedCsv = await caller.form.exportCsv({ blockId: leadBlock.id });
    expect(exportedCsv.rowCount).toBe(1);
    expect(exportedCsv.csv).toContain("LEAD_GATE");
    expect(exportedCsv.csv).toContain("fan@example.com");
    expect(exportedCsv.csv).toContain("Aarav");

    // Gated FILE_DOWNLOAD: wrong password -> 403; right password -> 200 + signed URL
    expect(
      (await unlockReq({ blockId: gatedFileBlock.id, password: "nope" })).status
    ).toBe(403);
    const okFileRes = await unlockReq({
      blockId: gatedFileBlock.id,
      password: "FileKey99",
    });
    expect(okFileRes.status).toBe(200);
    expect(await okFileRes.json()).toEqual({
      unlocked: true,
      destinationUrl: "https://signed.r2.test/vip-blueprint.pdf?sig=ok",
      isDownload: true,
    });

    // Brute-force rate limit: RATE_LIMIT_GATE_MAX attempts allowed, next attempt -> 429
    const bruteIp = `198.51.100.${Math.floor(Math.random() * 200) + 10}`;
    for (let attempt = 0; attempt < env.RATE_LIMIT_GATE_MAX; attempt++) {
      const res = await unlockReq(
        { blockId: pwBlock.id, password: `bad-${attempt}` },
        { ip: bruteIp, skipRateLimit: false }
      );
      expect(res.status).toBe(403);
    }
    const throttledRes = await unlockReq(
      { blockId: pwBlock.id, password: "OpenSesame42" },
      { ip: bruteIp, skipRateLimit: false }
    );
    expect(throttledRes.status).toBe(429);

    // Lite mode strips ALL gated blocks and disables unlock endpoint (404)
    const pastExpiry = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    await db
      .update(workspaces)
      .set({ accessExpiresAt: pastExpiry, subscriptionStatus: "LITE" })
      .where(eq(workspaces.id, workspaceId));

    const liteRes = await renderBioResponseForSlug(slug, { db });
    const liteHtml = await liteRes.text();
    expect(liteHtml).toContain("Public Homepage");
    expect(liteHtml).not.toContain("VIP Vault");
    expect(liteHtml).not.toContain("VIP Blueprint PDF");
    expect(liteHtml).not.toContain('data-ll-gate-dialog="true"');

    const liteUnlockRes = await unlockReq({
      blockId: pwBlock.id,
      password: "OpenSesame42",
    });
    expect(liteUnlockRes.status).toBe(404);
  });
});
