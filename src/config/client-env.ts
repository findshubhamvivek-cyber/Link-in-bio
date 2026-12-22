export const clientEnv = {
  appName: process.env.NEXT_PUBLIC_APP_NAME ?? "Linklease",
  appUrl: process.env.NEXT_PUBLIC_APP_URL ?? "",
  publicUrl: process.env.NEXT_PUBLIC_PUBLIC_URL ?? "",
  turnstileSiteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "",
} as const;
