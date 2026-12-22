import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db";
import { slugRedirects, workspaces } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { closeRedis } from "@/lib/redis";
import { renderBioResponseForSlug } from "@/lib/renderer/serve-bio";
import { checkSlugAvailability } from "@/lib/trust/slug";
import { createTRPCContext } from "@/server/trpc/init";
import { createCaller } from "@/server/trpc/root";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

describe("Phase 1: Workspace/Profile CRUD, Citext Slugs & Reserved List", () => {
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    await cleanupUsersByIds(createdUserIds);
    await closeRedis();
    await closeDb();
  });

  async function createSignedUpCaller() {
    const auth = getAuth();
    const email = `${uniqueTestId("prof")}@example.com`;
    const res = await auth.api.signUpEmail({
      body: { name: "Creator", email, password: "StrongPassword!2026" },
    });
    createdUserIds.push(res.user.id);

    const caller = createCaller(
      await createTRPCContext({
        headers: new Headers(),
        skipRateLimit: true,
        userOverride: {
          id: res.user.id,
          email,
          name: "Creator",
          emailVerified: true,
          role: "USER",
          timezone: "Asia/Kolkata",
          twoFactorEnabled: false,
        },
      })
    );

    return { userId: res.user.id, caller };
  }

  it("enforces workspace profile limits and supports full profile CRUD", async () => {
    const { caller } = await createSignedUpCaller();

    const ws = await caller.workspace.current();
    expect(ws.workspace.profileLimit).toBe(1);

    const slug1 = uniqueTestId("alpha");
    const created = await caller.profile.create({
      slug: slug1,
      displayName: "Alpha Creator",
      bio: "Initial bio",
    });
    expect(created.slug).toBe(slug1);

    // Second profile rejected when Starter limit = 1
    await expect(
      caller.profile.create({
        slug: uniqueTestId("beta"),
        displayName: "Beta Creator",
      })
    ).rejects.toThrow(/allows up to 1/i);

    const updated = await caller.profile.update({
      profileId: created.id,
      displayName: "Alpha Updated",
    });
    expect(updated.displayName).toBe("Alpha Updated");

    await caller.profile.delete({ profileId: created.id });
    const list = await caller.profile.list();
    expect(list).toHaveLength(0);
  });

  it("rejects case-insensitive duplicate slugs, reserved slugs, and Cyrillic homoglyphs", async () => {
    const db = getDb();
    const { userId, caller } = await createSignedUpCaller();
    await db.update(workspaces).set({ profileLimit: 3 }).where(eq(workspaces.ownerId, userId));

    const baseSlug = uniqueTestId("riya");
    await caller.profile.create({
      slug: baseSlug,
      displayName: "Riya",
    });

    // Case-insensitive collision via citext
    const caseCheck = await checkSlugAvailability(baseSlug.toUpperCase(), { db });
    expect(caseCheck.valid).toBe(false);
    if (!caseCheck.valid) {
      expect(caseCheck.code).toBe("TAKEN");
    }

    // Reserved slug from DB seed
    const reservedCheck = await checkSlugAvailability("ADMIN", { db });
    expect(reservedCheck.valid).toBe(false);
    if (!reservedCheck.valid) {
      expect(reservedCheck.code).toBe("RESERVED");
    }

    // Cyrillic 'а' (\u0430) homoglyph
    const homoglyphCheck = await checkSlugAvailability("\u0430dmin123", { db });
    expect(homoglyphCheck.valid).toBe(false);
    if (!homoglyphCheck.valid) {
      expect(homoglyphCheck.code).toBe("HOMOGLYPH_REJECTED");
    }
  });

  it("creates a 90-day redirect when renaming a profile slug and serves HTTP 301", async () => {
    const db = getDb();
    const { caller } = await createSignedUpCaller();

    const oldSlug = uniqueTestId("oldslug");
    const newSlug = uniqueTestId("newslug");
    const created = await caller.profile.create({
      slug: oldSlug,
      displayName: "Rename Test",
    });

    await caller.profile.update({
      profileId: created.id,
      slug: newSlug,
    });

    const [redirectRow] = await db
      .select()
      .from(slugRedirects)
      .where(eq(slugRedirects.oldSlug, oldSlug));

    expect(redirectRow).toBeDefined();
    expect(redirectRow.expiresAt.getTime()).toBeGreaterThan(Date.now() + 89 * 86_400_000);

    const response = await renderBioResponseForSlug(oldSlug, { db });
    expect(response.status).toBe(301);
    expect(response.headers.get("Location")).toContain(`/${newSlug}`);
  });
});
