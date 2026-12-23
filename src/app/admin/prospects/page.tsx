import type { Metadata } from "next";
import { ProspectsAdminClient } from "@/components/admin/prospects-admin-client";
import { getEnv } from "@/config/env";
import { requireAdminPageAccess } from "@/lib/admin-guard";
import { getThemePresets } from "@/lib/renderer/presets";

export const metadata: Metadata = {
  title: "Admin · Outreach Funnel",
  robots: { index: false, follow: false },
};

export default async function AdminProspectsPage() {
  const admin = await requireAdminPageAccess();
  const env = getEnv();

  return (
    <ProspectsAdminClient
      appName={env.APP_NAME}
      adminEmail={admin.email}
      twoFactorEnabled={admin.twoFactorEnabled}
      defaultGrantDays={env.PROSPECT_DEFAULT_GRANT_DAYS}
      themePresets={getThemePresets()}
    />
  );
}
