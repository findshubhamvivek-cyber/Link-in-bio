import { and, eq, isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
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
  "analytics",
  "tools",
  "settings",
  "billing",
]);

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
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
    })
    .from(users)
    .where(and(eq(users.id, session.user.id), isNull(users.deletedAt)))
    .limit(1);

  if (!dbUser) {
    redirect("/login");
  }

  const resolvedSearch = await searchParams;
  const rawTab = resolvedSearch?.tab;
  const initialTab: StudioTab =
    rawTab && VALID_TABS.has(rawTab as StudioTab) ? (rawTab as StudioTab) : "content";

  const catalog = getBlockCatalog();

  return (
    <WorkspaceStudio
      user={dbUser}
      initialTab={initialTab}
      appName={env.APP_NAME}
      publicBaseUrl={env.PUBLIC_URL}
      liteMaxLinks={env.LITE_MAX_LINKS}
      slugMinLength={env.SLUG_MIN_LENGTH}
      couponPrefix={env.COUPON_CODE_PREFIX}
      maxTabsPerProfile={env.MAX_TABS_PER_PROFILE}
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
