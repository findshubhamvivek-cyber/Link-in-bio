import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { users, workspaceMembers, workspaces } from "@/db/schema";
import { sha256Hex } from "@/lib/trust/crypto";

export const PROSPECT_POOL_USER_ID = "system-prospect-pool";
const PROSPECT_POOL_PROFILE_LIMIT = 1_000_000;
const FAR_FUTURE_YEAR = 2099;

export function generateOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashOpaqueToken(token: string): string {
  return sha256Hex(token.trim());
}

export function hmacSaltedHash(namespace: string, value: string): string {
  const env = getEnv();
  return createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(`${namespace}:${value.trim().toLowerCase()}`)
    .digest("hex");
}

export function hashProspectSlug(slug: string): string {
  return hmacSaltedHash("prospect_opt_out_slug", slug);
}

export function hashProspectSourceUrl(sourceUrl: string): string {
  try {
    const parsed = new URL(sourceUrl.trim());
    parsed.hash = "";
    const normalized = `${parsed.origin.toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
    return hmacSaltedHash("prospect_opt_out_source", normalized);
  } catch {
    return hmacSaltedHash("prospect_opt_out_source", sourceUrl);
  }
}

export function hashClaimOtpCode(claimId: string, email: string, code: string): string {
  return hmacSaltedHash("claim_otp", `${claimId}:${email.trim().toLowerCase()}:${code.trim()}`);
}

export function safeHashEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf-8");
  const bufB = Buffer.from(b, "utf-8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Ensures the single dedicated holding PROSPECT workspace exists.
 * Keeping unclaimed prospects inside this isolated PROSPECT workspace preserves
 * UNIQUE(workspaces.owner_id) for all real users and guarantees public slugs return 404 until claimed.
 */
export async function ensureProspectPoolWorkspace(db: Database = getDb()) {
  const env = getEnv();
  const poolEmail = `prospect-pool@${env.APP_HOST}`;

  await db
    .insert(users)
    .values({
      id: PROSPECT_POOL_USER_ID,
      name: `${env.APP_NAME} Prospect Pool`,
      email: poolEmail,
      emailVerified: true,
      role: "USER",
      timezone: "UTC",
      twoFactorEnabled: false,
    })
    .onConflictDoNothing({ target: users.id });

  const [existingWs] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.ownerId, PROSPECT_POOL_USER_ID))
    .limit(1);

  if (existingWs) {
    return existingWs;
  }

  const [createdWs] = await db
    .insert(workspaces)
    .values({
      name: `${env.APP_NAME} Prospect Pool`,
      ownerId: PROSPECT_POOL_USER_ID,
      plan: "PRO",
      subscriptionStatus: "PROSPECT",
      accessExpiresAt: new Date(Date.UTC(FAR_FUTURE_YEAR, 0, 1)),
      profileLimit: PROSPECT_POOL_PROFILE_LIMIT,
    })
    .onConflictDoNothing({ target: workspaces.ownerId })
    .returning();

  const workspace =
    createdWs ??
    (
      await db
        .select()
        .from(workspaces)
        .where(eq(workspaces.ownerId, PROSPECT_POOL_USER_ID))
        .limit(1)
    )[0];

  if (!workspace) {
    throw new Error("Could not provision holding PROSPECT workspace.");
  }

  await db
    .insert(workspaceMembers)
    .values({
      workspaceId: workspace.id,
      userId: PROSPECT_POOL_USER_ID,
      role: "OWNER",
    })
    .onConflictDoNothing();

  return workspace;
}
