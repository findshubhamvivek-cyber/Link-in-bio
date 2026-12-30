import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { twoFactor } from "better-auth/plugins";
import { and, eq, ne } from "drizzle-orm";
import { DESIGN_TOKENS } from "@/config/design-tokens";
import { getEnv } from "@/config/env";
import { getDb } from "@/db";
import {
  oauthAccounts,
  profiles,
  sessions,
  twoFactors,
  users,
  verifications,
  workspaceMembers,
  workspaces,
} from "@/db/schema";
import { isClaimSignupBypassActive } from "@/lib/auth-context";
import { markProfileDirty } from "@/lib/cache/purge-batcher";
import { sendEmail } from "@/lib/email";
import { sha256Hex } from "@/lib/trust/crypto";
import { isDisposableEmail } from "@/lib/trust/disposable-email";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";

const MS_PER_DAY = 86_400_000;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function buildVerificationIdempotencyKey(userId: string, url: string): string {
  try {
    const token = new URL(url).searchParams.get("token") ?? url;
    return `verify-email:${userId}:${sha256Hex(token).slice(0, 24)}`;
  } catch {
    return `verify-email:${userId}:${sha256Hex(url).slice(0, 24)}`;
  }
}

function buildAuthInstance() {
  const env = getEnv();
  const db = getDb();

  const socialProviders =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? {
          google: {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
            scope: ["openid", "email", "profile"],
          },
        }
      : undefined;

  return betterAuth({
    appName: env.APP_NAME,
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: Array.from(new Set([env.APP_URL, env.PUBLIC_URL, env.BETTER_AUTH_URL])),
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: users,
        session: sessions,
        account: oauthAccounts,
        verification: verifications,
        twoFactor: twoFactors,
      },
    }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      minPasswordLength: env.AUTH_MIN_PASSWORD_LENGTH,
      maxPasswordLength: env.AUTH_MAX_PASSWORD_LENGTH,
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        if (isClaimSignupBypassActive()) {
          return;
        }
        const safeName = escapeHtml(user.name || "there");
        const safeUrl = escapeHtml(url);
        const appName = escapeHtml(env.APP_NAME);
        await sendEmail({
          to: user.email,
          subject: `Verify your ${env.APP_NAME} email`,
          text: `Hi ${user.name || "there"}, verify your ${env.APP_NAME} email to index your public page: ${url}`,
          html: `<div style="font-family: ${DESIGN_TOKENS.fontSans}; color: ${DESIGN_TOKENS.ink}; max-width: 520px; margin: 0 auto; padding: 32px 24px;">
            <h1 style="font-size: 22px; font-weight: 600; margin: 0 0 12px;">Verify your email</h1>
            <p style="font-size: 15px; line-height: 1.6; color: ${DESIGN_TOKENS.inkSecondary}; margin: 0 0 24px;">Hi ${safeName}, confirm your email address so your ${appName} page can be indexed by search engines.</p>
            <a href="${safeUrl}" style="display: inline-block; background: ${DESIGN_TOKENS.brand}; color: ${DESIGN_TOKENS.canvas}; text-decoration: none; font-weight: 600; padding: 12px 24px; border-radius: 999px;">Verify email address</a>
          </div>`,
          idempotencyKey: buildVerificationIdempotencyKey(user.id, url),
        });
      },
      afterEmailVerification: async (user) => {
        const ownedWorkspaces = await db
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(
            and(
              eq(workspaces.ownerId, user.id),
              ne(workspaces.subscriptionStatus, "PROSPECT")
            )
          );

        for (const ws of ownedWorkspaces) {
          const updatedProfiles = await db
            .update(profiles)
            .set({ isNoindex: false, updatedAt: new Date() })
            .where(eq(profiles.workspaceId, ws.id))
            .returning({ id: profiles.id, slug: profiles.slug });

          for (const profile of updatedProfiles) {
            await markProfileDirty({ profileId: profile.id, slug: profile.slug });
          }
        }
      },
    },
    socialProviders,
    user: {
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "USER",
          input: false,
        },
        timezone: {
          type: "string",
          required: false,
          defaultValue: "UTC",
          input: true,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (!isClaimSignupBypassActive()) {
              const signupEnabled = await isFeatureEnabled("organic_signup_enabled", db);
              if (!signupEnabled) {
                throw new APIError("FORBIDDEN", {
                  message: "Self-serve signup is currently paused.",
                });
              }
            }
            if (await isDisposableEmail(user.email, db)) {
              throw new APIError("BAD_REQUEST", {
                message: "Disposable email addresses are not permitted.",
              });
            }
          },
          after: async (user) => {
            const now = new Date();
            const accessExpiresAt = new Date(
              now.getTime() + env.TRIAL_DURATION_DAYS * MS_PER_DAY
            );

            await db.transaction(async (tx) => {
              const [createdWorkspace] = await tx
                .insert(workspaces)
                .values({
                  name: `${user.name || "Personal"} Workspace`,
                  ownerId: user.id,
                  plan: "STARTER",
                  subscriptionStatus: "TRIALING",
                  accessExpiresAt,
                  profileLimit: env.DEFAULT_STARTER_PROFILE_LIMIT,
                })
                .onConflictDoNothing({ target: workspaces.ownerId })
                .returning({ id: workspaces.id });

              if (createdWorkspace) {
                await tx
                  .insert(workspaceMembers)
                  .values({
                    workspaceId: createdWorkspace.id,
                    userId: user.id,
                    role: "OWNER",
                  })
                  .onConflictDoNothing();
              }
            });
          },
        },
      },
    },
    plugins: [
      twoFactor({
        issuer: env.APP_NAME,
      }),
      nextCookies(),
    ],
  });
}

type AuthInstance = ReturnType<typeof buildAuthInstance>;

let authInstance: AuthInstance | null = null;

export function getAuth(): AuthInstance {
  if (!authInstance) {
    authInstance = buildAuthInstance();
  }
  return authInstance;
}

export function resetAuthInstanceForTests(): void {
  authInstance = null;
}
