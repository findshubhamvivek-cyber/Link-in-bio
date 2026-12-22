import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth/auth-form";
import { clientEnv } from "@/config/client-env";
import { getEnv } from "@/config/env";
import { getAuth } from "@/lib/auth";

export const metadata: Metadata = {
  title: "Create account",
};

export default async function SignupPage() {
  const env = getEnv();
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session?.user?.id) {
    redirect("/dashboard");
  }

  return (
    <AuthForm
      mode="signup"
      appName={env.APP_NAME}
      googleEnabled={Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)}
      turnstileSiteKey={clientEnv.turnstileSiteKey}
    />
  );
}
