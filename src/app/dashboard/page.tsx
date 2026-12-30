import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AccountRecoveryCard } from "@/components/dashboard/account-recovery-card";
import type { StudioTab } from "@/components/dashboard/types";
import { WorkspaceStudio } from "@/components/dashboard/workspace-studio";
import { getEnv } from "@/config/env";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { getEmbedProviders } from "@/lib/renderer/embeds";
import {
  getBlockCatalog,
  getShaderPresets,
  getSocialPlatformOptions,
  getThemePresets,
} from "@/lib/renderer/presets";
import { getQrStyleCatalog } from "@/lib/schemas/growth-tools";

export const metadata: Metadata = {
  title: "Studio",
};

const VALID_TABS = new Set<StudioTab>([
  "content",
  "appearance",
  "ai",
  "analytics",
  "tools",
  "settings",
  "billing",
]);

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string;
    profileId?: string;
    ig?: string;
    ig_error?: string;
  }>;
}) {
  const reqHeaders = await headers();
  const env = getEnv();
  const session = await getAuth().api.getSession({ headers: reqHeaders });
  if (!session?.user?.id) {
    redirect("/login");
  }

  const [dbUser] = await getDb()
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      emailVerified: users.emailVerified,
      role: users.role,
      timezone: users.timezone,
      twoFactorEnabled: users.twoFactorEnabled,
      deletedAt: users.deletedAt,
    })
    .from(users)
    .where(eq(users.id, session.user.id))
    .limit(1);

  if (!dbUser) {
    redirect("/login");
  }

  if (dbUser.deletedAt) {
    const purgeAt = new Date(
      dbUser.deletedAt.getTime() + env.ACCOUNT_DELETION_GRACE_DAYS * 86_400_000
    );
    if (purgeAt <= new Date()) {
      redirect("/login");
    }
    return (
      <AccountRecoveryCard
        appName={env.APP_NAME}
        email={dbUser.email}
        purgeScheduledIso={purgeAt.toISOString()}
        graceDays={env.ACCOUNT_DELETION_GRACE_DAYS}
      />
    );
  }

  const resolvedSearch = await searchParams;
  const rawTab = resolvedSearch?.tab;
  const initialTab: StudioTab =
    rawTab && VALID_TABS.has(rawTab as StudioTab) ? (rawTab as StudioTab) : "content";
  const initialProfileId =
    resolvedSearch?.profileId && UUID_REGEX.test(resolvedSearch.profileId)
      ? resolvedSearch.profileId
      : null;

  const catalog = getBlockCatalog();

  return (
    <WorkspaceStudio
      user={{
        id: dbUser.id,
        name: dbUser.name,
        email: dbUser.email,
        emailVerified: dbUser.emailVerified,
        role: dbUser.role,
        timezone: dbUser.timezone,
        twoFactorEnabled: dbUser.twoFactorEnabled,
      }}
      initialTab={initialTab}
      initialProfileId={initialProfileId}
      igStatus={resolvedSearch?.ig ?? null}
      igError={resolvedSearch?.ig_error ?? null}
      appName={env.APP_NAME}
      publicBaseUrl={env.PUBLIC_URL}
      liteMaxLinks={env.LITE_MAX_LINKS}
      slugMinLength={env.SLUG_MIN_LENGTH}
      couponPrefix={env.COUPON_CODE_PREFIX}
      maxTabsPerProfile={env.MAX_TABS_PER_PROFILE}
      blockTrashRetentionDays={env.BLOCK_TRASH_RETENTION_DAYS}
      themePresets={getThemePresets()}
      shaderPresets={getShaderPresets()}
      blockCatalog={catalog.blocks}
      linkLayouts={catalog.linkLayouts}
      socialPlatforms={getSocialPlatformOptions()}
      embedProviders={getEmbedProviders()}
      qrStyleCatalog={getQrStyleCatalog()}
    />
  );
}
