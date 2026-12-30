import type { Metadata } from "next";
import { CouponsAdminClient } from "@/components/admin/coupons-admin-client";
import { getEnv } from "@/config/env";
import { requireAdminPageAccess } from "@/lib/admin-guard";

export const metadata: Metadata = {
  title: "Admin · Coupon Studio",
  robots: { index: false, follow: false },
};

export default async function AdminCouponsPage() {
  const admin = await requireAdminPageAccess();
  const env = getEnv();

  return (
    <CouponsAdminClient
      appName={env.APP_NAME}
      adminEmail={admin.email}
      twoFactorEnabled={admin.twoFactorEnabled}
      defaultDurationDays={env.COUPON_DEFAULT_DURATION_DAYS}
      minDurationDays={env.COUPON_MIN_DURATION_DAYS}
      maxDurationDays={env.COUPON_MAX_DURATION_DAYS}
      defaultPrefix={env.COUPON_CODE_PREFIX}
    />
  );
}
