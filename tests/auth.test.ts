import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { GET as authHttpGet } from "@/app/api/auth/[...all]/route";
import { closeDb, getDb } from "@/db";
import { adminAuditLog, profiles, users, workspaces } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { setEmailObserverForTests, type SendEmailInput } from "@/lib/email";
import { closeRedis } from "@/lib/redis";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

describe("Phase 1: Auth, Verification & Admin 2FA", () => {
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    setEmailObserverForTests(null);
    await cleanupUsersByIds(createdUserIds);
    await closeRedis();
    await closeDb();
  });

  it("signs up user, provisions 14-day TRIALING workspace, and lifts profile noindex via HTTP email verification redirect", async () => {
    const db = getDb();
    const auth = getAuth();
    const sentEmails: SendEmailInput[] = [];
    setEmailObserverForTests((mail) => sentEmails.push(mail));

    const email = `${uniqueTestId("auth")}@example.com`;
    const signUpRes = await auth.api.signUpEmail({
      body: {
        name: "Creator Test",
        email,
        password: "StrongPassword!2026",
      },
    });

    expect(signUpRes.user.email).toBe(email);
    createdUserIds.push(signUpRes.user.id);

    const [ws] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.ownerId, signUpRes.user.id));

    expect(ws).toBeDefined();
    expect(ws.subscriptionStatus).toBe("TRIALING");
    expect(ws.accessExpiresAt.getTime()).toBeGreaterThan(Date.now() + 13 * 86_400_000);

    // Create an organic profile while email is still unverified -> must be noindex
    const caller = createCaller(
      await createTRPCContext({
        headers: new Headers(),
        skipRateLimit: true,
        userOverride: {
          id: signUpRes.user.id,
          email,
          name: "Creator Test",
          emailVerified: false,
          role: "USER",
          timezone: "UTC",
          twoFactorEnabled: false,
        },
      })
    );

    const slug = uniqueTestId("creator").toLowerCase();
    const createdProfile = await caller.profile.create({
      slug,
      displayName: "Creator",
      bio: "Bio",
    });
    expect(createdProfile.isNoindex).toBe(true);

    // Extract real verification link from Better Auth email and hit HTTP GET route handler
    const verifyMail = sentEmails.find((m) => m.to === email);
    expect(verifyMail).toBeDefined();
    expect(verifyMail?.idempotencyKey).toMatch(/^verify-email:[^:]+:[0-9a-f]{24}$/);
    const urlMatch = verifyMail?.text.match(/https?:\/\/\S+/);
    expect(urlMatch?.[0]).toBeTruthy();

    const verifyUrl = new URL(urlMatch![0]);
    verifyUrl.searchParams.set("callbackURL", "/dashboard");
    const httpRes = await authHttpGet(new Request(verifyUrl.toString()));
    expect(httpRes.status).toBe(302);
    expect(httpRes.headers.get("Cache-Control")).toBe("private, no-store");

    const [updatedProfile] = await db
      .select({ isNoindex: profiles.isNoindex })
      .from(profiles)
      .where(eq(profiles.id, createdProfile.id));

    expect(updatedProfile?.isNoindex).toBe(false);
  });

  it("rejects disposable email domains during signup", async () => {
    const auth = getAuth();
    const email = `${uniqueTestId("disp")}@mailinator.com`;

    await expect(
      auth.api.signUpEmail({
        body: {
          name: "Disposable User",
          email,
          password: "StrongPassword!2026",
        },
      })
    ).rejects.toThrow(/Disposable email/i);
  });

  it("blocks admin mutations without TOTP 2FA and writes admin_audit_log when 2FA is enabled", async () => {
    const db = getDb();
    const auth = getAuth();
    const email = `${uniqueTestId("admin")}@example.com`;
    const signUpRes = await auth.api.signUpEmail({
      body: {
        name: "Admin User",
        email,
        password: "StrongPassword!2026",
      },
    });
    createdUserIds.push(signUpRes.user.id);

    await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, signUpRes.user.id));

    const callerNo2fa = createCaller(
      await createTRPCContext({
        headers: new Headers(),
        skipRateLimit: true,
        userOverride: {
          id: signUpRes.user.id,
          email,
          name: "Admin User",
          emailVerified: true,
          role: "ADMIN",
          timezone: "UTC",
          twoFactorEnabled: false,
        },
      })
    );

    await expect(callerNo2fa.admin.listFeatureFlags()).rejects.toThrow(/two-factor/i);

    const callerWith2fa = createCaller(
      await createTRPCContext({
        headers: new Headers(),
        skipRateLimit: true,
        userOverride: {
          id: signUpRes.user.id,
          email,
          name: "Admin User",
          emailVerified: true,
          role: "ADMIN",
          timezone: "UTC",
          twoFactorEnabled: true,
        },
      })
    );

    const flagKey = uniqueTestId("flag");
    await callerWith2fa.admin.setFeatureFlag({
      key: flagKey,
      enabled: true,
      description: "Test flag",
    });

    const [auditRow] = await db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.targetId, flagKey));

    expect(auditRow).toBeDefined();
    expect(auditRow.action).toBe("feature_flag.set");
    expect(auditRow.adminId).toBe(signUpRes.user.id);

    // Clean up audit log before user delete (FK restrict)
    await db.delete(adminAuditLog).where(eq(adminAuditLog.adminId, signUpRes.user.id));
  });
});
