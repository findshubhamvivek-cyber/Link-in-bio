export const clientEnv = {
  appName: process.env.NEXT_PUBLIC_APP_NAME ?? "",
  appUrl: process.env.NEXT_PUBLIC_APP_URL ?? "",
  publicUrl: process.env.NEXT_PUBLIC_PUBLIC_URL ?? "",
  turnstileSiteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "",
  queryStaleTimeMs: Number(process.env.NEXT_PUBLIC_QUERY_STALE_TIME_MS ?? 30_000),
} as const;
