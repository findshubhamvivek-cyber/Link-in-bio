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
    (v) => (typeof v === "string" ? (v.trim() === "" ? undefined : v.trim()) : v),
    z
      .string()
      .refine(
        (v) =>
          /^[0-9a-fA-F]{64}$/.test(v) ||
          (/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(v) &&
            Buffer.from(v, "base64").length === 32),
        {
          message:
            "TOKEN_ENCRYPTION_KEY must be a canonical 64-char hex string or valid 32-byte base64 key",
        }
      )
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

  // Hardening & Trust/Safety Tuning (Zero Hardcoding)
  WEB_RISK_UNKNOWN_CACHE_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  WEB_RISK_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(5000),
  BLOCK_RESCAN_INTERVAL_SECONDS: z.coerce.number().int().min(300).max(604800).default(86400),
  BLOCK_RESCAN_BATCH_SIZE: z.coerce.number().int().min(10).max(5000).default(500),
  MAINTENANCE_CLEANUP_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(300)
    .max(604800)
    .default(86400),
  UPLOAD_PENDING_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  UPLOAD_MAX_INPUT_PIXELS: z.coerce.number().int().min(1_000_000).max(200_000_000).default(40_000_000),
  CF_PURGE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  CF_PURGE_MAX_BATCHES_PER_TICK: z.coerce.number().int().min(1).max(10).default(5),
  IMPORTER_ROBOTS_TIMEOUT_MS: z.coerce.number().int().min(500).max(15000).default(3000),
  IMPORTER_ROBOTS_MAX_BYTES: z.coerce.number().int().min(4096).max(524288).default(131072),
  IMPORTER_MAX_LINKS: z.coerce.number().int().min(1).max(100).default(20),
  IMPORTER_MAX_SOCIALS: z.coerce.number().int().min(1).max(50).default(15),
  PROSPECT_ACTIVE_VIEWS_THRESHOLD: z.coerce.number().int().min(1).max(10000).default(50),
  PROSPECT_POOL_PROFILE_LIMIT: z.coerce.number().int().min(1000).max(10_000_000).default(1_000_000),
  CLAIM_CODE_RESEND_MAX_PER_EMAIL: z.coerce.number().int().min(1).max(20).default(3),
  CLAIM_CODE_RESEND_WINDOW_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
  COUPON_MIN_DURATION_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  COUPON_MAX_DURATION_DAYS: z.coerce.number().int().min(30).max(730).default(365),
  COUPON_EXPORT_MAX_ROWS: z.coerce.number().int().min(100).max(10000).default(2000),
  ADMIN_ALERT_EMAIL: optionalNonEmpty,

  // Production Hardening: Timeouts, Payload Caps & Operational Batch Bounds
  DODO_API_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  RESEND_API_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(8000),
  WEBHOOK_MAX_BODY_BYTES: z.coerce.number().int().min(16384).max(2_097_152).default(262_144),
  WEBHOOK_SIGNATURE_TOLERANCE_SECONDS: z.coerce.number().int().min(30).max(1800).default(300),
  ANALYTICS_BEACON_MAX_BYTES: z.coerce.number().int().min(256).max(16384).default(2048),
  ANALYTICS_TOP_LINKS_LIMIT: z.coerce.number().int().min(3).max(50).default(10),
  ANALYTICS_TOP_REFERRERS_LIMIT: z.coerce.number().int().min(3).max(50).default(8),
  ACCOUNT_HARD_DELETE_BATCH_SIZE: z.coerce.number().int().min(10).max(1000).default(100),
  FORM_SUBMISSION_EXPORT_MAX_ROWS: z.coerce.number().int().min(100).max(50000).default(5000),
  SCHEDULE_RECONCILE_BUFFER_SECONDS: z.coerce.number().int().min(15).max(3600).default(60),
  CUSTOM_HOST_REDIRECT_CACHE_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  DOMAIN_VERIFY_BATCH_SIZE: z.coerce.number().int().min(10).max(500).default(100),
  SHORTLINK_DEFAULT_CODE_LENGTH: z.coerce.number().int().min(3).max(16).default(7),
  SHORTLINK_CODE_GEN_MAX_ATTEMPTS: z.coerce.number().int().min(2).max(20).default(6),
  SHORTLINK_RESCAN_BATCH_SIZE: z.coerce.number().int().min(50).max(5000).default(500),
  INSTAGRAM_API_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  INSTAGRAM_DEFAULT_TOKEN_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(86400)
    .max(7_776_000)
    .default(5_184_000),
  INSTAGRAM_SYNC_BATCH_SIZE: z.coerce.number().int().min(10).max(1000).default(200),
  INSTAGRAM_REFRESH_BATCH_SIZE: z.coerce.number().int().min(10).max(1000).default(100),
  BULK_PROSPECT_MAX_CSV_BYTES: z.coerce.number().int().min(10000).max(5_242_880).default(500_000),
  BULK_PROSPECT_STALE_MINUTES: z.coerce.number().int().min(5).max(180).default(20),
  BULK_PROSPECT_MAX_ACTIVE_BATCHES: z.coerce.number().int().min(1).max(20).default(2),
  PROSPECT_MIN_GRANT_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  PROSPECT_MAX_GRANT_DAYS: z.coerce.number().int().min(30).max(730).default(365),
  QR_LOGO_MAX_BYTES: z.coerce.number().int().min(16384).max(2_097_152).default(524_288),

  // Release v1.2 Phase 1: Public REST API (/api/v1/*) & Scoped API Keys
  API_KEY_PREFIX: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{1,15}$/, "API_KEY_PREFIX must be lowercase alphanumeric/underscore (2-16 chars)")
    .default("ll_live"),
  MAX_API_KEYS_PER_WORKSPACE: z.coerce.number().int().min(1).max(100).default(10),
  API_KEY_MIN_EXPIRY_DAYS: z.coerce.number().int().min(1).max(90).default(1),
  API_KEY_MAX_EXPIRY_DAYS: z.coerce.number().int().min(30).max(1095).default(365),
  API_KEY_LAST_USED_DEBOUNCE_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  RATE_LIMIT_API_KEY_MAX: z.coerce.number().int().min(10).max(10000).default(120),
  RATE_LIMIT_API_KEY_WINDOW_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
  RATE_LIMIT_API_WORKSPACE_MAX: z.coerce.number().int().min(20).max(50000).default(300),
  RATE_LIMIT_API_WORKSPACE_WINDOW_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
  API_V1_MAX_BODY_BYTES: z.coerce.number().int().min(4096).max(1_048_576).default(131_072),
  API_V1_DEFAULT_PAGE_SIZE: z.coerce.number().int().min(5).max(100).default(25),
  API_V1_MAX_PAGE_SIZE: z.coerce.number().int().min(10).max(200).default(100),

  // Release v1.2 Phase 2: ESP Integrations & Automated Lead Sync
  ESP_MAILCHIMP_API_DOMAIN: z
    .string()
    .trim()
    .min(4)
    .default("api.mailchimp.com"),
  ESP_KIT_API_BASE_URL: z.string().url().default("https://api.kit.com"),
  ESP_BEEHIIV_API_BASE_URL: z.string().url().default("https://api.beehiiv.com"),
  ESP_DELIVERY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(10000),
  ESP_MAX_RESPONSE_BYTES: z.coerce.number().int().min(4096).max(262_144).default(65_536),
  ESP_MAX_CONNECTIONS_PER_WORKSPACE: z.coerce.number().int().min(1).max(50).default(5),
  ESP_DELIVERY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  ESP_DELIVERY_BACKOFF_MS: z.coerce.number().int().min(1000).max(300_000).default(15000),
  ESP_AUTO_DISABLE_FAILURE_THRESHOLD: z.coerce.number().int().min(3).max(100).default(15),
  ESP_DELIVERY_LOG_RETENTION_DAYS: z.coerce.number().int().min(7).max(365).default(30),
  ESP_RECENT_LOGS_LIMIT: z.coerce.number().int().min(5).max(100).default(20),

  // Release v1.2 Phase 3: AI Studio & Visitor AI Chat
  AI_API_BASE_URL: optionalNonEmpty.refine(
    (value) => !value || /^https?:\/\/.+/.test(value),
    "AI_API_BASE_URL must be a valid http(s) URL"
  ),
  AI_API_KEY: optionalNonEmpty,
  AI_MODEL: optionalNonEmpty,
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(2000).max(60000).default(20000),
  AI_MAX_PROMPT_CHARS: z.coerce.number().int().min(100).max(4000).default(1200),
  AI_MAX_CONTEXT_CHARS: z.coerce.number().int().min(500).max(24000).default(6000),
  AI_EDITOR_MAX_TOKENS: z.coerce.number().int().min(200).max(4000).default(1000),
  AI_WORDMARK_MAX_TOKENS: z.coerce.number().int().min(200).max(4000).default(1200),
  AI_CHAT_MAX_TOKENS: z.coerce.number().int().min(64).max(1500).default(400),
  AI_CHAT_MAX_HISTORY_TURNS: z.coerce.number().int().min(1).max(20).default(6),
  AI_WORDMARK_MAX_SVG_BYTES: z.coerce.number().int().min(2048).max(65536).default(16384),
  AI_QUOTA_STARTER_MONTHLY_TOKENS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(5_000_000)
    .default(50_000),
  AI_QUOTA_PRO_MONTHLY_TOKENS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(20_000_000)
    .default(250_000),
  AI_EDIT_SESSION_RETENTION_DAYS: z.coerce.number().int().min(7).max(365).default(90),
  RATE_LIMIT_AI_STUDIO_MAX: z.coerce.number().int().min(1).max(500).default(20),
  RATE_LIMIT_AI_STUDIO_WINDOW_SECONDS: z.coerce.number().int().min(10).max(3600).default(600),
  RATE_LIMIT_AI_CHAT_MAX: z.coerce.number().int().min(1).max(500).default(15),
  RATE_LIMIT_AI_CHAT_WINDOW_SECONDS: z.coerce.number().int().min(10).max(3600).default(600),

  // Release v1.2 Phase 4: /tools/* SEO Micro-Tools & Scale-Out Readiness (§6.3)
  DATABASE_READ_URL: optionalNonEmpty,
  DB_READ_POOL_MAX: z.coerce.number().int().positive().max(200).default(20),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
  DB_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(15_000),
  DB_POOLER_MODE: z.enum(["direct", "transaction", "session"]).default("direct"),
  REPLICA_ID: optionalNonEmpty,
  HEALTH_CHECK_TIMEOUT_MS: z.coerce.number().int().min(500).max(15_000).default(3_000),
  SHUTDOWN_GRACE_PERIOD_MS: z.coerce.number().int().min(1000).max(60_000).default(10_000),
  TOOLS_API_MAX_BODY_BYTES: z.coerce.number().int().min(1024).max(131_072).default(16_384),
  TOOLS_LINK_CHECKER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(20_000).default(6_000),
  TOOLS_LINK_CHECKER_MAX_BYTES: z.coerce.number().int().min(16_384).max(1_048_576).default(262_144),
  TOOLS_LINK_CHECKER_MAX_REDIRECTS: z.coerce.number().int().min(0).max(10).default(5),
  TOOLS_USERNAME_SUGGESTION_LIMIT: z.coerce.number().int().min(1).max(10).default(4),
  TOOLS_QR_MAX_CONTENT_CHARS: z.coerce.number().int().min(64).max(2048).default(512),
  RATE_LIMIT_TOOLS_LINK_CHECK_MAX: z.coerce.number().int().min(1).max(500).default(15),
  RATE_LIMIT_TOOLS_LINK_CHECK_WINDOW_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
  RATE_LIMIT_TOOLS_USERNAME_MAX: z.coerce.number().int().min(1).max(500).default(30),
  RATE_LIMIT_TOOLS_USERNAME_WINDOW_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
  RATE_LIMIT_TOOLS_QR_MAX: z.coerce.number().int().min(1).max(500).default(30),
  RATE_LIMIT_TOOLS_QR_WINDOW_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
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
