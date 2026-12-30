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

export const metadata: Metadata = {
  title: "Sign in",
};

export function sanitizeNextPath(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (
    !value ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    /[\r\n\t\0]/.test(value)
  ) {
    return "/dashboard";
  }
  return value;
}

export default async function LoginPage(props: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const reqHeaders = await headers();
  const env = getEnv();
  const params = await props.searchParams;
  const redirectTo = sanitizeNextPath(params.next);
  const session = await getAuth().api.getSession({ headers: reqHeaders });
  if (session?.user?.id) {
    const [activeUser] = await getDb()
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, session.user.id), isNull(users.deletedAt)))
      .limit(1);
    if (activeUser) {
      redirect(redirectTo);
    }
  }

  return (
    <AuthForm
      mode="login"
      appName={env.APP_NAME}
      googleEnabled={Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)}
      turnstileSiteKey={clientEnv.turnstileSiteKey}
      turnstileScriptUrl={env.TURNSTILE_SCRIPT_URL}
      minPasswordLength={env.AUTH_MIN_PASSWORD_LENGTH}
      trialDurationDays={env.TRIAL_DURATION_DAYS}
      redirectTo={redirectTo}
    />
  );
}
