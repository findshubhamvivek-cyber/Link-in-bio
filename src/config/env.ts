import { z } from "zod";

const csvList = z
  .string()
  .min(1)
  .transform((value) =>
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );

const variantWidthsSchema = z
  .string()
  .min(1)
  .transform((value, ctx) => {
    const entries: Array<{ name: string; width: number }> = [];
    for (const pair of value.split(",")) {
      const [rawName, rawWidth] = pair.split(":").map((part) => part.trim());
      const width = Number(rawWidth);
      if (!rawName || !Number.isInteger(width) || width <= 0) {
        ctx.addIssue({
          code: "custom",
          message: `Invalid UPLOAD_VARIANT_WIDTHS entry: "${pair}"`,
        });
        return z.NEVER;
      }
      entries.push({ name: rawName, width });
    }
    return entries;
  });

const optionalNonEmpty = z
  .string()
  .optional()
  .transform((value) => (value && value.trim().length > 0 ? value.trim() : undefined));

const serverEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

  APP_NAME: z.string().min(1),
  APP_URL: z.string().url(),
  PUBLIC_URL: z.string().url(),
  APP_HOST: z.string().min(1),
  PUBLIC_HOST: z.string().min(1),

  DATABASE_URL: z.string().min(1),
  DB_POOL_MAX: z.coerce.number().int().positive().default(20),

  REDIS_QUEUE_URL: z.string().min(1),
  REDIS_CACHE_URL: z.string().min(1),

  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.string().url(),

  GOOGLE_CLIENT_ID: optionalNonEmpty,
  GOOGLE_CLIENT_SECRET: optionalNonEmpty,

  S3_ENDPOINT: optionalNonEmpty,
  S3_REGION: z.string().min(1).default("auto"),
  S3_BUCKET: optionalNonEmpty,
  S3_ACCESS_KEY_ID: optionalNonEmpty,
  S3_SECRET_ACCESS_KEY: optionalNonEmpty,
  S3_PUBLIC_BASE_URL: optionalNonEmpty,

  UPLOAD_MAX_BYTES: z.coerce.number().int().positive().default(5_242_880),
  UPLOAD_PRESIGN_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  UPLOAD_ALLOWED_MIME_TYPES: csvList.default(["image/jpeg", "image/png", "image/webp", "image/avif"]),
  UPLOAD_VARIANT_WIDTHS: variantWidthsSchema.default([
    { name: "sm", width: 240 },
    { name: "md", width: 640 },
    { name: "lg", width: 1280 },
  ]),
  UPLOAD_WEBP_QUALITY: z.coerce.number().int().min(1).max(100).default(82),

  RESEND_API_KEY: optionalNonEmpty,
  RESEND_API_URL: z.string().url().default("https://api.resend.com/emails"),
  EMAIL_FROM: z.string().min(3),

  TURNSTILE_SECRET_KEY: optionalNonEmpty,
  TURNSTILE_VERIFY_URL: z.string().url().default("https://challenges.cloudflare.com/turnstile/v0/siteverify"),

  WEB_RISK_API_KEY: optionalNonEmpty,
  WEB_RISK_API_URL: z.string().url().default("https://webrisk.googleapis.com/v1/uris:search"),
  WEB_RISK_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(86400),

  TRIAL_DURATION_DAYS: z.coerce.number().int().positive().default(14),
  DEFAULT_STARTER_PROFILE_LIMIT: z.coerce.number().int().positive().default(1),
  DEFAULT_PRO_PROFILE_LIMIT: z.coerce.number().int().positive().default(5),
  SLUG_REDIRECT_TTL_DAYS: z.coerce.number().int().positive().default(90),
  LITE_MAX_LINKS: z.coerce.number().int().positive().default(5),

  PUBLIC_CACHE_MAX_AGE_SECONDS: z.coerce.number().int().nonnegative().default(86400),
  PUBLIC_CACHE_SWR_SECONDS: z.coerce.number().int().nonnegative().default(86400),
  PUBLIC_CACHE_SIE_SECONDS: z.coerce.number().int().nonnegative().default(86400),

  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_AUTH_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_API_MAX: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_API_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_UPLOAD_MAX: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_UPLOAD_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cachedEnv: ServerEnv | null = null;

export function getEnv(): ServerEnv {
  if (cachedEnv) {
    return cachedEnv;
  }

  const parsed = serverEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid server environment configuration: ${details}`);
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}
