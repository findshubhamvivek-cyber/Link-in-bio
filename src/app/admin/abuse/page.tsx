import type { Metadata } from "next";
import { AbuseAdminClient } from "@/components/admin/abuse-admin-client";
import { getEnv } from "@/config/env";
import { requireAdminPageAccess } from "@/lib/admin-guard";

export const metadata: Metadata = {
  title: "Admin · Trust & Safety",
  robots: { index: false, follow: false },
};

export default async function AdminAbusePage() {
  const admin = await requireAdminPageAccess();
  const env = getEnv();

  return (
    <AbuseAdminClient
      appName={env.APP_NAME}
      publicBaseUrl={env.PUBLIC_URL}
      adminEmail={admin.email}
      twoFactorEnabled={admin.twoFactorEnabled}
    />
  );
}
