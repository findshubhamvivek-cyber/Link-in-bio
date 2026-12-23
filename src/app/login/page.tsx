import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth/auth-form";
import { clientEnv } from "@/config/client-env";
import { getEnv } from "@/config/env";
import { getAuth } from "@/lib/auth";

export const metadata: Metadata = {
  title: "Sign in",
};

function sanitizeNextPath(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !value.startsWith("/") || value.startsWith("//")) {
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
    redirect(redirectTo);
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
