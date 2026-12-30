import { and, eq, isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth/auth-form";
import { clientEnv } from "@/config/client-env";
import { getEnv } from "@/config/env";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";

export const metadata: Metadata = {
  title: "Create account",
};

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ ref?: string }>;
}) {
  const reqHeaders = await headers();
  const env = getEnv();
  const session = await getAuth().api.getSession({ headers: reqHeaders });
  if (session?.user?.id) {
    const [activeUser] = await getDb()
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, session.user.id), isNull(users.deletedAt)))
      .limit(1);
    if (activeUser) {
      redirect("/dashboard");
    }
  }

  const resolvedSearch = await searchParams;
  const referredBySlug =
    typeof resolvedSearch?.ref === "string" && resolvedSearch.ref.trim().length >= 2
      ? resolvedSearch.ref.trim().toLowerCase()
      : undefined;

  const organicSignupEnabled = await isFeatureEnabled("organic_signup_enabled");

  return (
    <AuthForm
      mode="signup"
      appName={env.APP_NAME}
      googleEnabled={Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)}
      turnstileSiteKey={clientEnv.turnstileSiteKey}
      turnstileScriptUrl={env.TURNSTILE_SCRIPT_URL}
      minPasswordLength={env.AUTH_MIN_PASSWORD_LENGTH}
      trialDurationDays={env.TRIAL_DURATION_DAYS}
      organicSignupEnabled={organicSignupEnabled}
      couponPrefix={env.COUPON_CODE_PREFIX}
      referredBySlug={referredBySlug}
    />
  );
}
