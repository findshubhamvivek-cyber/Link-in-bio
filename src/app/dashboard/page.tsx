import { and, eq, isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { WorkspaceStudio } from "@/components/dashboard/workspace-studio";
import { getEnv } from "@/config/env";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { getEmbedProviders } from "@/lib/renderer/embeds";
import { getSocialPlatformOptions, getThemePresets } from "@/lib/renderer/presets";

export const metadata: Metadata = {
  title: "Studio",
};

export default async function DashboardPage() {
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
      twoFactorEnabled: users.twoFactorEnabled,
    })
    .from(users)
    .where(and(eq(users.id, session.user.id), isNull(users.deletedAt)))
    .limit(1);

  if (!dbUser) {
    redirect("/login");
  }

  return (
    <WorkspaceStudio
      user={dbUser}
      appName={env.APP_NAME}
      publicBaseUrl={env.PUBLIC_URL}
      liteMaxLinks={env.LITE_MAX_LINKS}
      slugMinLength={env.SLUG_MIN_LENGTH}
      couponPrefix={env.COUPON_CODE_PREFIX}
      themePresets={getThemePresets()}
      socialPlatforms={getSocialPlatformOptions()}
      embedProviders={getEmbedProviders()}
    />
  );
}
