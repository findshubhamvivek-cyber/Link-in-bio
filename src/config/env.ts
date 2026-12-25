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
  AUTH_MIN_PASSWORD_LENGTH: z.coerce.number().int().min(8).max(64).default(8),
  AUTH_MAX_PASSWORD_LENGTH: z.coerce.number().int().min(16).max(256).default(128),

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
  UPLOAD_IMMUTABLE_MAX_AGE_SECONDS: z.coerce.number().int().positive().default(31_536_000),
  UPLOAD_ALLOWED_MIME_TYPES: csvList.default(["image/jpeg", "image/png", "image/webp", "image/avif"]),
  UPLOAD_VARIANT_WIDTHS: variantWidthsSchema.default([
    { name: "sm", width: 240 },
    { name: "md", width: 640 },
    { name: "lg", width: 1280 },
  ]),
  UPLOAD_WEBP_QUALITY: z.coerce.number().int().min(1).max(100).default(82),

  RESEND_API_KEY: optionalNonEmpty,
  RESEND_API_URL: z.string().url(),
  EMAIL_FROM: z.string().min(3),

  TURNSTILE_SECRET_KEY: optionalNonEmpty,
  TURNSTILE_VERIFY_URL: z.string().url(),
  TURNSTILE_SCRIPT_URL: z.string().url(),

  WEB_RISK_API_KEY: optionalNonEmpty,
  WEB_RISK_API_URL: z.string().url(),
  WEB_RISK_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(86400),

  DISPOSABLE_DOMAIN_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
  FEATURE_FLAG_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(60),

  TRIAL_DURATION_DAYS: z.coerce.number().int().positive().default(14),
  DEFAULT_STARTER_PROFILE_LIMIT: z.coerce.number().int().positive().default(1),
  DEFAULT_PRO_PROFILE_LIMIT: z.coerce.number().int().positive().default(5),
  SLUG_MIN_LENGTH: z.coerce.number().int().min(2).max(20).default(3),
  SLUG_MAX_LENGTH: z.coerce.number().int().min(10).max(80).default(40),
  SLUG_REDIRECT_TTL_DAYS: z.coerce.number().int().positive().default(90),
  LITE_MAX_LINKS: z.coerce.number().int().positive().default(5),

  PUBLIC_CACHE_MAX_AGE_SECONDS: z.coerce.number().int().nonnegative().default(86400),
  PUBLIC_CACHE_SWR_SECONDS: z.coerce.number().int().nonnegative().default(86400),
  PUBLIC_CACHE_SIE_SECONDS: z.coerce.number().int().nonnegative().default(86400),
  PUBLIC_NOT_FOUND_CACHE_SECONDS: z.coerce.number().int().nonnegative().default(60),

  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_AUTH_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_API_MAX: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_API_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_UPLOAD_MAX: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_UPLOAD_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_REPORT_MAX: z.coerce.number().int().positive().default(5),
  RATE_LIMIT_REPORT_WINDOW_SECONDS: z.coerce.number().int().positive().default(900),

  WORKER_IMAGE_CONCURRENCY: z.coerce.number().int().positive().default(2),
  WORKER_LINK_SCAN_CONCURRENCY: z.coerce.number().int().positive().default(5),
  QUEUE_DEFAULT_ATTEMPTS: z.coerce.number().int().positive().default(3),
  QUEUE_BACKOFF_MS: z.coerce.number().int().positive().default(2000),
  QUEUE_KEEP_COMPLETED: z.coerce.number().int().positive().default(500),
  QUEUE_KEEP_FAILED: z.coerce.number().int().positive().default(1000),

  CF_API_BASE_URL: z.string().url(),
  CF_ZONE_ID: optionalNonEmpty,
  CF_API_TOKEN: optionalNonEmpty,
  CF_PURGE_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(300).default(15),
  CF_PURGE_MAX_TAGS_PER_REQUEST: z.coerce.number().int().min(1).max(100).default(100),
  CF_PURGE_BACKLOG_ALERT_THRESHOLD: z.coerce.number().int().positive().default(250),
  CF_DIRTY_TAGS_REDIS_KEY: z.string().min(1).default("cf:dirty_tags"),

  PROSPECT_TTL_DAYS: z.coerce.number().int().positive().default(30),
  PROSPECT_DEFAULT_GRANT_DAYS: z.coerce.number().int().positive().default(180),
  PROSPECT_CLEANUP_INTERVAL_SECONDS: z.coerce.number().int().min(60).max(86400).default(3600),
  CLAIM_CODE_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(10),
  CLAIM_CODE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  COUPON_CODE_PREFIX: z.string().regex(/^[A-Z0-9]{2,8}$/).default("LL6M"),
  COUPON_DEFAULT_DURATION_DAYS: z.coerce.number().int().positive().default(180),
  IMPORTER_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(5000),
  IMPORTER_MAX_BYTES: z.coerce.number().int().min(65536).max(10_485_760).default(2_097_152),
  IMPORTER_MAX_REDIRECTS: z.coerce.number().int().min(0).max(10).default(5),
  IMPORTER_ROBOTS_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
  RATE_LIMIT_CLAIM_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_CLAIM_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_COUPON_MAX: z.coerce.number().int().positive().default(5),
  RATE_LIMIT_COUPON_WINDOW_SECONDS: z.coerce.number().int().positive().default(900),
  RATE_LIMIT_IMPORT_MAX: z.coerce.number().int().positive().default(15),
  RATE_LIMIT_IMPORT_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),

  // Phase 4: Dodo Payments Billing
  DODO_API_BASE_URL: z.string().url(),
  DODO_API_KEY: optionalNonEmpty,
  DODO_WEBHOOK_SECRET: optionalNonEmpty,
  DODO_PRODUCT_STARTER_MONTHLY_USD: optionalNonEmpty,
  DODO_PRODUCT_STARTER_YEARLY_USD: optionalNonEmpty,
  DODO_PRODUCT_PRO_MONTHLY_USD: optionalNonEmpty,
  DODO_PRODUCT_PRO_YEARLY_USD: optionalNonEmpty,
  DODO_PRODUCT_STARTER_MONTHLY_INR: optionalNonEmpty,
  DODO_PRODUCT_STARTER_YEARLY_INR: optionalNonEmpty,
  DODO_PRODUCT_PRO_MONTHLY_INR: optionalNonEmpty,
  DODO_PRODUCT_PRO_YEARLY_INR: optionalNonEmpty,
  DODO_MAX_TRIAL_DAYS: z.coerce.number().int().min(1).max(30).default(30),
  DODO_GRACE_PERIOD_DAYS: z.coerce.number().int().min(1).max(14).default(3),
  DODO_RENEWAL_BUFFER_DAYS: z.coerce.number().int().min(0).max(7).default(1),
  PAY_EARLY_PROMO_WINDOW_DAYS: z.coerce.number().int().min(1).max(30).default(30),
  PAY_EARLY_TRIAL_WINDOW_DAYS: z.coerce.number().int().min(1).max(14).default(7),

  // Phase 4: Entitlement Lifecycle, Reminders & Reconciliation
  ENTITLEMENT_LIFECYCLE_INTERVAL_SECONDS: z.coerce.number().int().min(60).max(86400).default(3600),
  REMINDER_RETRY_INTERVAL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),
  REMINDER_RETRY_AGE_MINUTES: z.coerce.number().int().min(1).max(120).default(15),
  REMINDER_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  REMINDER_TARGET_LOCAL_HOUR: z.coerce.number().int().min(0).max(23).default(10),
  REMINDER_BATCH_SIZE: z.coerce.number().int().min(10).max(2000).default(500),
  BILLING_RECONCILE_INTERVAL_SECONDS: z.coerce.number().int().min(300).max(604800).default(86400),
  RESEND_WEBHOOK_SECRET: optionalNonEmpty,

  // Phase 4: Analytics Beacon & Partitioned Storage
  ANALYTICS_REDIS_LIST_KEY: z.string().min(1).default("analytics:events"),
  ANALYTICS_DEDUP_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(1800),
  ANALYTICS_FLUSH_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(300).default(5),
  ANALYTICS_FLUSH_BATCH_SIZE: z.coerce.number().int().min(10).max(5000).default(1000),
  ANALYTICS_RAW_RETENTION_DAYS: z.coerce.number().int().min(7).max(365).default(90),
  ANALYTICS_PARTITION_INTERVAL_SECONDS: z.coerce.number().int().min(300).max(604800).default(86400),

  // Phase 4: Privacy, Compliance & Ops
  ACCOUNT_DELETION_GRACE_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  ACCOUNT_HARD_DELETE_INTERVAL_SECONDS: z.coerce.number().int().min(300).max(604800).default(86400),
  SAFE_BROWSING_CHECK_INTERVAL_SECONDS: z.coerce.number().int().min(3600).max(2592000).default(604800),
  LEGAL_ENTITY_NAME: z.string().min(1),
  LEGAL_SUPPORT_EMAIL: z.string().email(),
  LEGAL_GRIEVANCE_OFFICER_NAME: z.string().min(1),
  LEGAL_GRIEVANCE_OFFICER_EMAIL: z.string().email(),
  LEGAL_JURISDICTION: z.string().min(1).default("India"),
  SENTRY_DSN: optionalNonEmpty,

  // Release v1.1 Phase 1: Blocks, Tabs, Trash, Forms & Private File Downloads
  S3_PRIVATE_BUCKET: optionalNonEmpty,
  BLOCK_TRASH_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  BLOCK_TRASH_CLEANUP_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(604800)
    .default(86400),
  UPLOAD_FILE_MAX_BYTES: z.coerce.number().int().positive().default(8_388_608),
  UPLOAD_FILE_PRESIGN_GET_TTL_SECONDS: z.coerce.number().int().min(10).max(600).default(60),
  RATE_LIMIT_FORM_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_FORM_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_FILE_DOWNLOAD_MAX: z.coerce.number().int().positive().default(30),
  RATE_LIMIT_FILE_DOWNLOAD_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
  MAX_TABS_PER_PROFILE: z.coerce.number().int().min(1).max(12).default(6),
  FORM_SUBMISSION_RETENTION_DAYS: z.coerce.number().int().min(30).max(1825).default(365),

  // Release v1.1 Phase 2: Block Scheduling & Content Gates
  RATE_LIMIT_GATE_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_GATE_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
  GATE_MAX_PASSWORD_LENGTH: z.coerce.number().int().min(8).max(256).default(128),
  SCHEDULE_RECONCILE_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(3600)
    .default(300),

  // Release v1.1 Phase 3: Custom Domains (Cloudflare for SaaS), QR Studio & Branded Shortlinks
  CF_SAAS_FALLBACK_ORIGIN: optionalNonEmpty,
  DOMAIN_CACHE_TTL_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
  DOMAIN_NEGATIVE_CACHE_TTL_SECONDS: z.coerce.number().int().min(5).max(600).default(30),
  DOMAIN_VERIFY_POLL_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(30)
    .max(3600)
    .default(120),
  SHORTLINK_RESCAN_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(300)
    .max(604800)
    .default(86400),
  MAX_CUSTOM_DOMAINS_PRO: z.coerce.number().int().min(1).max(50).default(5),
  MAX_SHORTLINKS_PER_WORKSPACE: z.coerce.number().int().min(10).max(10000).default(500),
  MAX_QR_CODES_PER_WORKSPACE: z.coerce.number().int().min(10).max(2000).default(100),
  SHORTLINK_CODE_MIN_LENGTH: z.coerce.number().int().min(2).max(16).default(3),
  SHORTLINK_CODE_MAX_LENGTH: z.coerce.number().int().min(8).max(64).default(32),
  QR_MIN_CONTRAST_RATIO: z.coerce.number().min(1.5).max(10).default(3.0),

  // Release v1.1 Phase 4: Bulk CSV Prospects, Claim Reversal & Instagram Business Auto-Sync
  TOKEN_ENCRYPTION_KEY: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z
      .string()
      .refine((v) => /^[0-9a-fA-F]{64}$/.test(v) || Buffer.from(v, "base64").length === 32, {
        message: "TOKEN_ENCRYPTION_KEY must be a 64-char hex string or 32-byte base64 key",
      })
      .optional()
  ),
  META_APP_ID: optionalNonEmpty,
  META_APP_SECRET: optionalNonEmpty,
  META_GRAPH_API_BASE_URL: z.string().url(),
  META_OAUTH_AUTHORIZE_URL: z.string().url(),
  META_TOKEN_EXCHANGE_URL: z.string().url(),
  INSTAGRAM_SYNC_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(300)
    .max(604800)
    .default(21600),
  INSTAGRAM_TOKEN_REFRESH_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(300)
    .max(604800)
    .default(86400),
  INSTAGRAM_TOKEN_REFRESH_THRESHOLD_DAYS: z.coerce.number().int().min(1).max(45).default(14),
  INSTAGRAM_MAX_IMPORT_POSTS: z.coerce.number().int().min(1).max(24).default(12),
  INSTAGRAM_OAUTH_STATE_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
  BULK_PROSPECT_MAX_ROWS: z.coerce.number().int().min(1).max(500).default(100),
  BULK_PROSPECT_EXPORT_TTL_SECONDS: z.coerce.number().int().min(60).max(7200).default(900),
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
