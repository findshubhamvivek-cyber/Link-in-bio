import type { Metadata } from "next";
import { connection } from "next/server";
import { ReportAbuseForm } from "@/components/support/report-abuse-form";
import { clientEnv } from "@/config/client-env";
import { getEnv } from "@/config/env";

export const metadata: Metadata = {
  title: "Report a page",
};

export default async function SupportPage({
  searchParams,
}: {
  searchParams: Promise<{ report?: string }>;
}) {
  await connection();
  const params = await searchParams;
  const env = getEnv();

  return (
    <ReportAbuseForm
      appName={env.APP_NAME}
      initialSlug={(params.report ?? "").trim()}
      turnstileSiteKey={clientEnv.turnstileSiteKey}
      turnstileScriptUrl={env.TURNSTILE_SCRIPT_URL}
    />
  );
}
