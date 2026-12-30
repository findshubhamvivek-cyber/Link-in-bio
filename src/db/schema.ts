import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { citext } from "./custom-types";
import type {
  BlockData,
  BlockGateConfig,
  BlockType,
  CustomStyles,
  ProfileSettings,
  SeoConfig,
  ThemeConfig,
  TrackingPixelsConfig,
  VcardConfig,
} from "@/lib/schemas/bio";
import type { QrDesignConfig } from "@/lib/schemas/growth-tools";
import type { EspConnectionConfig } from "@/lib/esp/providers";
import type {
  AiDiffEntry,
  AiProfilePatch,
  AiProfileSnapshot,
} from "@/lib/ai/schemas";

export const userRoleEnum = pgEnum("user_role", ["USER", "ADMIN"]);
export const planTierEnum = pgEnum("plan_tier", ["STARTER", "PRO"]);
export const billingIntervalEnum = pgEnum("billing_interval", ["MONTHLY", "YEARLY"]);
export const subscriptionStatusEnum = pgEnum("subscription_status", [
  "PROSPECT",
  "TRIALING",
  "PROMO",
  "ACTIVE",
  "ON_HOLD",
  "LITE",
]);
export const workspaceRoleEnum = pgEnum("workspace_role", ["OWNER", "ADMIN", "EDITOR"]);
export const blockTypeEnum = pgEnum("block_type", [
  "LINK",
  "SOCIALS",
  "TEXT",
  "DIVIDER",
  "MEDIA",
  "FOLDER",
  "FORM",
  "COUNTDOWN",
  "FILE_DOWNLOAD",
  "ANNOUNCE",
  "FAQ",
  "TESTIMONIALS",
  "TIMELINE",
  "RESUME",
  "CALENDAR",
  "QUOTE",
  "MARQUEE",
  "INSTAGRAM",
]);
export const formSubmissionSourceEnum = pgEnum("form_submission_source", [
  "FORM",
  "LEAD_GATE",
]);
export const uploadStatusEnum = pgEnum("upload_status", ["PENDING", "READY", "FAILED"]);
export const linkVerdictEnum = pgEnum("link_verdict", [
  "SAFE",
  "MALICIOUS",
  "UNWANTED",
  "SOCIAL_ENGINEERING",
  "UNKNOWN",
]);
export const abuseReportStatusEnum = pgEnum("abuse_report_status", [
  "OPEN",
  "REVIEWED",
  "DISMISSED",
  "ACTIONED",
]);
export const prospectStatusEnum = pgEnum("prospect_status", [
  "CREATED",
  "PREVIEW_VIEWED",
  "CLAIMED",
  "OPTED_OUT",
  "EXPIRED_RECYCLED",
  "REVERSED",
]);
export const bulkImportStatusEnum = pgEnum("bulk_import_status", [
  "QUEUED",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
]);
export const couponStatusEnum = pgEnum("coupon_status", [
  "AVAILABLE",
  "REDEEMED",
  "REVOKED",
]);
export const promoGrantSourceEnum = pgEnum("promo_grant_source", ["CLAIM", "COUPON"]);
export const notificationStatusEnum = pgEnum("notification_status", [
  "PENDING",
  "SENT",
  "FAILED",
  "SKIPPED",
]);
export const analyticsEventTypeEnum = pgEnum("analytics_event_type", [
  "VIEW",
  "CLICK",
  "LITE_REFERRAL",
  "SHORTLINK_CLICK",
  "QR_SCAN",
]);
export const analyticsPageModeEnum = pgEnum("analytics_page_mode", ["FULL", "LITE"]);
export const customDomainTargetEnum = pgEnum("custom_domain_target", [
  "PROFILE",
  "SHORTLINK",
]);
export const customDomainStatusEnum = pgEnum("custom_domain_status", [
  "PENDING_DNS",
  "PENDING_SSL",
  "ACTIVE",
  "FAILED",
]);
export const qrTargetTypeEnum = pgEnum("qr_target_type", [
  "PROFILE",
  "BLOCK",
  "SHORTLINK",
  "CUSTOM_URL",
]);
export const espProviderEnum = pgEnum("esp_provider", [
  "MAILCHIMP",
  "KIT",
  "BEEHIIV",
  "WEBHOOK",
]);
export const espDeliveryStatusEnum = pgEnum("esp_delivery_status", [
  "PENDING",
  "DELIVERED",
  "FAILED",
  "SKIPPED",
]);
export const aiFeatureEnum = pgEnum("ai_feature", [
  "PAGE_EDITOR",
  "WORDMARK",
  "VISITOR_CHAT",
]);
export const aiEditSessionStatusEnum = pgEnum("ai_edit_session_status", [
  "PREVIEW",
  "APPLIED",
  "UNDONE",
  "DISCARDED",
]);

export interface BulkProspectRowReport {
  rowNumber: number;
  slug: string;
  sourceUrl: string | null;
  status: "CREATED" | "SKIPPED" | "FAILED";
  reason?: string;
  claimId?: string;
  profileId?: string;
}

export interface TemplateBlockSnapshot {
  type: BlockType;
  layout: string;
  title: string;
  url?: string | null;
  data: BlockData;
  customStyles?: CustomStyles | null;
}

export interface TemplateSnapshot {
  themePresetId: string;
  bio: string;
  blocks: TemplateBlockSnapshot[];
}

export interface UploadVariants {
  [variantName: string]: {
    r2Key: string;
    publicUrl: string;
    width: number;
    height: number;
    size: number;
    mime: string;
  };
}

// Identity & Better Auth tables
export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: citext("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  role: userRoleEnum("role").notNull().default("USER"),
  timezone: text("timezone").notNull().default("UTC"),
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
  emailBouncedAt: timestamp("email_bounced_at", { withTimezone: true }),
  marketingUnsubscribedAt: timestamp("marketing_unsubscribed_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("sessions_user_id_idx").on(table.userId)]
);

export const oauthAccounts = pgTable(
  "oauth_accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("oauth_accounts_user_id_idx").on(table.userId)]
);

export const verifications = pgTable(
  "verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("verifications_identifier_idx").on(table.identifier)]
);

export const twoFactors = pgTable(
  "two_factors",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    verified: boolean("verified").notNull().default(true),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (table) => [
    index("two_factors_secret_idx").on(table.secret),
    index("two_factors_user_id_idx").on(table.userId),
  ]
);

// Tenancy
export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    plan: planTierEnum("plan").notNull().default("STARTER"),
    billingInterval: billingIntervalEnum("billing_interval"),
    billingCurrency: text("billing_currency"),
    subscriptionStatus: subscriptionStatusEnum("subscription_status")
      .notNull()
      .default("TRIALING"),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }).notNull(),
    graceEndsAt: timestamp("grace_ends_at", { withTimezone: true }),
    dodoCustomerId: text("dodo_customer_id"),
    dodoSubscriptionId: text("dodo_subscription_id"),
    disputeFlaggedAt: timestamp("dispute_flagged_at", { withTimezone: true }),
    referredBySlug: citext("referred_by_slug"),
    profileLimit: integer("profile_limit").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Enforces 1 owned workspace per user in v1.0 to prevent promo stacking
    uniqueIndex("workspaces_owner_id_unique_idx").on(table.ownerId),
    index("workspaces_access_expires_at_idx").on(table.accessExpiresAt),
    index("workspaces_dodo_sub_idx").on(table.dodoSubscriptionId),
  ]
);

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: workspaceRoleEnum("role").notNull().default("OWNER"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId] }),
    index("workspace_members_user_id_idx").on(table.userId),
  ]
);

// Media uploads
export const uploads = pgTable(
  "uploads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    uploadedByUserId: text("uploaded_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    r2Key: text("r2_key").notNull().unique(),
    publicUrl: text("public_url").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    width: integer("width"),
    height: integer("height"),
    variants: jsonb("variants").$type<UploadVariants>().notNull().default({}),
    isPrivate: boolean("is_private").notNull().default(false),
    originalFilename: text("original_filename"),
    status: uploadStatusEnum("status").notNull().default("PENDING"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("uploads_workspace_id_idx").on(table.workspaceId)]
);

// Bio engine
export const profiles = pgTable(
  "profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    slug: citext("slug").notNull().unique(),
    displayName: text("display_name").notNull(),
    bio: text("bio").notNull().default(""),
    avatarUploadId: uuid("avatar_upload_id").references(() => uploads.id, {
      onDelete: "set null",
    }),
    theme: jsonb("theme").$type<ThemeConfig>().notNull(),
    seo: jsonb("seo").$type<SeoConfig>().notNull().default({}),
    settings: jsonb("settings")
      .$type<ProfileSettings>()
      .notNull()
      .default({ showShareButton: true, showReportLink: true }),
    vcardConfig: jsonb("vcard_config")
      .$type<VcardConfig>()
      .notNull()
      .default({ enabled: false }),
    trackingPixels: jsonb("tracking_pixels")
      .$type<TrackingPixelsConfig>()
      .notNull()
      .default({}),
    liteLinkIds: uuid("lite_link_ids").array().notNull().default([]),
    isNoindex: boolean("is_noindex").notNull().default(true),
    isSuspended: boolean("is_suspended").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("profiles_workspace_id_idx").on(table.workspaceId)]
);

export const profileTabs = pgTable(
  "profile_tabs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    profileId: uuid("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    slug: citext("slug").notNull(),
    label: text("label").notNull(),
    orderKey: text("order_key").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    isVisible: boolean("is_visible").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("profile_tabs_profile_slug_uidx").on(table.profileId, table.slug),
    index("profile_tabs_profile_order_idx").on(table.profileId, table.orderKey),
  ]
);

export const slugRedirects = pgTable(
  "slug_redirects",
  {
    oldSlug: citext("old_slug").primaryKey(),
    profileId: uuid("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("slug_redirects_profile_id_idx").on(table.profileId),
    index("slug_redirects_expires_at_idx").on(table.expiresAt),
  ]
);

export const blocks = pgTable(
  "blocks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    profileId: uuid("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    tabId: uuid("tab_id").references(() => profileTabs.id, {
      onDelete: "set null",
    }),
    parentFolderId: uuid("parent_folder_id").references((): AnyPgColumn => blocks.id, {
      onDelete: "cascade",
    }),
    orderKey: text("order_key").notNull(),
    type: blockTypeEnum("type").notNull(),
    layout: text("layout").notNull().default("button"),
    title: text("title").notNull().default(""),
    url: text("url"),
    thumbnailUploadId: uuid("thumbnail_upload_id").references(() => uploads.id, {
      onDelete: "set null",
    }),
    fileUploadId: uuid("file_upload_id").references(() => uploads.id, {
      onDelete: "set null",
    }),
    data: jsonb("data").$type<BlockData>().notNull(),
    customStyles: jsonb("custom_styles").$type<CustomStyles>(),
    gateConfig: jsonb("gate_config").$type<BlockGateConfig>(),
    publishAt: timestamp("publish_at", { withTimezone: true }),
    unpublishAt: timestamp("unpublish_at", { withTimezone: true }),
    isHidden: boolean("is_hidden").notNull().default(false),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("blocks_profile_order_idx").on(table.profileId, table.orderKey),
    index("blocks_profile_deleted_idx").on(table.profileId, table.deletedAt),
    index("blocks_schedule_window_idx").on(table.publishAt, table.unpublishAt),
  ]
);

export const formSubmissions = pgTable(
  "form_submissions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    profileId: uuid("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    blockId: uuid("block_id")
      .notNull()
      .references(() => blocks.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    email: citext("email"),
    answers: jsonb("answers").$type<Record<string, string>>().notNull().default({}),
    sourceType: formSubmissionSourceEnum("source_type").notNull().default("FORM"),
    submitterIpHash: text("submitter_ip_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("form_submissions_block_created_idx").on(table.blockId, table.createdAt),
    index("form_submissions_workspace_created_idx").on(table.workspaceId, table.createdAt),
  ]
);

// Trust, safety, audit & DB-backed configuration
export const linkScans = pgTable(
  "link_scans",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    urlHash: text("url_hash").notNull().unique(),
    normalizedUrl: text("normalized_url").notNull(),
    verdict: linkVerdictEnum("verdict").notNull(),
    threatTypes: jsonb("threat_types").$type<string[]>().notNull().default([]),
    scannedAt: timestamp("scanned_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("link_scans_expires_at_idx").on(table.expiresAt)]
);

export const abuseReports = pgTable(
  "abuse_reports",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    profileId: uuid("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    details: text("details").notNull().default(""),
    reporterIpHash: text("reporter_ip_hash").notNull(),
    status: abuseReportStatusEnum("status").notNull().default("OPEN"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("abuse_reports_profile_id_idx").on(table.profileId)]
);

export const adminAuditLog = pgTable(
  "admin_audit_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    adminId: text("admin_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    ipHash: text("ip_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("admin_audit_log_admin_id_idx").on(table.adminId)]
);

export const featureFlags = pgTable("feature_flags", {
  key: text("key").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  description: text("description").notNull().default(""),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const reservedSlugs = pgTable("reserved_slugs", {
  slug: citext("slug").primaryKey(),
  reason: text("reason").notNull().default("system_route"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const disposableEmailDomains = pgTable("disposable_email_domains", {
  domain: citext("domain").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Phase 3: Growth engine, prospect claims, templates, coupons & promo grants
export const templates = pgTable("templates", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: citext("slug").notNull().unique(),
  name: text("name").notNull(),
  niche: text("niche").notNull(),
  description: text("description").notNull().default(""),
  snapshot: jsonb("snapshot").$type<TemplateSnapshot>().notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const prospectClaims = pgTable(
  "prospect_claims",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    claimTokenHash: text("claim_token_hash").notNull().unique(),
    previewTokenHash: text("preview_token_hash").notNull().unique(),
    profileId: uuid("profile_id").references(() => profiles.id, { onDelete: "set null" }),
    prospectSlug: citext("prospect_slug").notNull(),
    batchTag: text("batch_tag").notNull().default("default"),
    grantPlan: planTierEnum("grant_plan").notNull().default("PRO"),
    grantDays: integer("grant_days").notNull().default(180),
    sourceUrl: text("source_url"),
    createdByAdminId: text("created_by_admin_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    previewViews: integer("preview_views").notNull().default(0),
    status: prospectStatusEnum("status").notNull().default("CREATED"),
    claimedByUserId: text("claimed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    claimedWorkspaceId: uuid("claimed_workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    optedOutAt: timestamp("opted_out_at", { withTimezone: true }),
    recycledAt: timestamp("recycled_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("prospect_claims_status_expires_idx").on(table.status, table.expiresAt),
    index("prospect_claims_batch_tag_idx").on(table.batchTag),
    index("prospect_claims_profile_id_idx").on(table.profileId),
  ]
);

export const claimEmailCodes = pgTable(
  "claim_email_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    claimId: uuid("claim_id")
      .notNull()
      .references(() => prospectClaims.id, { onDelete: "cascade" }),
    email: citext("email").notNull(),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("claim_email_codes_claim_email_idx").on(table.claimId, table.email)]
);

export const prospectOptOuts = pgTable(
  "prospect_opt_outs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    slugHash: text("slug_hash").notNull().unique(),
    sourceHash: text("source_hash"),
    optedOutAt: timestamp("opted_out_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("prospect_opt_outs_source_hash_idx").on(table.sourceHash)]
);

export const coupons = pgTable(
  "coupons",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    code: citext("code").notNull().unique(),
    batchTag: text("batch_tag").notNull().default("default"),
    planGranted: planTierEnum("plan_granted").notNull().default("PRO"),
    durationDays: integer("duration_days").notNull().default(180),
    maxRedemptions: integer("max_redemptions").notNull().default(1),
    redeemedCount: integer("redeemed_count").notNull().default(0),
    status: couponStatusEnum("status").notNull().default("AVAILABLE"),
    redeemBy: timestamp("redeem_by", { withTimezone: true }),
    createdByAdminId: text("created_by_admin_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("coupons_batch_tag_idx").on(table.batchTag),
    index("coupons_status_idx").on(table.status),
  ]
);

export const promoGrants = pgTable(
  "promo_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    source: promoGrantSourceEnum("source").notNull(),
    claimId: uuid("claim_id").references(() => prospectClaims.id, {
      onDelete: "set null",
    }),
    couponId: uuid("coupon_id").references(() => coupons.id, {
      onDelete: "set null",
    }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    plan: planTierEnum("plan").notNull(),
    durationDays: integer("duration_days").notNull(),
    grantedUntil: timestamp("granted_until", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Enforces strict anti-stacking: at most 1 promo grant per workspace
    uniqueIndex("promo_grants_workspace_id_unique_idx").on(table.workspaceId),
    index("promo_grants_user_id_idx").on(table.userId),
  ]
);

export const waitlistEntries = pgTable("waitlist_entries", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: citext("email").notNull().unique(),
  source: text("source").notNull().default("organic_signup"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Phase 4: Billing webhooks, reminder outbox & hourly analytics rollups
// Note: raw `analytics_events` uses native Postgres monthly range partitioning created in migration 0002.
export const billingWebhookEvents = pgTable("billing_webhook_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  webhookId: text("webhook_id").notNull().unique(),
  type: text("type").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
});

export const subscriptionNotifications = pgTable(
  "subscription_notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    cycleEndDate: text("cycle_end_date").notNull(),
    milestone: text("milestone").notNull(),
    status: notificationStatusEnum("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    providerMessageId: text("provider_message_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("sub_notif_workspace_cycle_milestone_uidx").on(
      table.workspaceId,
      table.cycleEndDate,
      table.milestone
    ),
    index("sub_notif_status_updated_idx").on(table.status, table.updatedAt),
  ]
);

export const analyticsHourlyRollups = pgTable(
  "analytics_hourly_rollups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    profileId: uuid("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    bucketHour: timestamp("bucket_hour", { withTimezone: true }).notNull(),
    eventType: analyticsEventTypeEnum("event_type").notNull(),
    blockKey: text("block_key").notNull().default(""),
    pageMode: analyticsPageModeEnum("page_mode").notNull().default("FULL"),
    referrerHost: text("referrer_host").notNull().default("direct"),
    count: integer("count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("analytics_hourly_rollup_key_uidx").on(
      table.profileId,
      table.bucketHour,
      table.eventType,
      table.blockKey,
      table.pageMode,
      table.referrerHost
    ),
    index("analytics_hourly_profile_bucket_idx").on(table.profileId, table.bucketHour),
  ]
);

// Release v1.1 Phase 3: Custom Domains (Cloudflare for SaaS), Branded Shortlinks & QR Studio
export const customDomains = pgTable(
  "custom_domains",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    profileId: uuid("profile_id").references(() => profiles.id, { onDelete: "set null" }),
    hostname: citext("hostname").notNull().unique(),
    targetType: customDomainTargetEnum("target_type").notNull().default("PROFILE"),
    status: customDomainStatusEnum("status").notNull().default("PENDING_DNS"),
    sslStatus: text("ssl_status").notNull().default("initializing"),
    cfHostnameId: text("cf_hostname_id"),
    txtName: text("txt_name"),
    txtValue: text("txt_value"),
    cnameTarget: text("cname_target").notNull(),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("custom_domains_workspace_idx").on(table.workspaceId),
    index("custom_domains_status_idx").on(table.status),
  ]
);

export const shortLinks = pgTable(
  "short_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    profileId: uuid("profile_id").references(() => profiles.id, { onDelete: "set null" }),
    domainId: uuid("domain_id").references(() => customDomains.id, { onDelete: "set null" }),
    code: citext("code").notNull(),
    title: text("title").notNull().default(""),
    destinationUrl: text("destination_url").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    clickCount: integer("click_count").notNull().default(0),
    lastVerdict: linkVerdictEnum("last_verdict").notNull().default("SAFE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("short_links_domain_code_uidx")
      .on(table.domainId, table.code)
      .where(sql`${table.domainId} IS NOT NULL`),
    uniqueIndex("short_links_platform_code_uidx")
      .on(table.code)
      .where(sql`${table.domainId} IS NULL`),
    index("short_links_workspace_idx").on(table.workspaceId),
  ]
);

export const qrCodes = pgTable(
  "qr_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    profileId: uuid("profile_id").references(() => profiles.id, { onDelete: "set null" }),
    blockId: uuid("block_id").references(() => blocks.id, { onDelete: "set null" }),
    shortLinkId: uuid("short_link_id").references(() => shortLinks.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    isDynamic: boolean("is_dynamic").notNull().default(true),
    shortCode: citext("short_code").unique(),
    targetType: qrTargetTypeEnum("target_type").notNull().default("PROFILE"),
    destinationUrl: text("destination_url").notNull(),
    design: jsonb("design").$type<QrDesignConfig>().notNull(),
    scanCount: integer("scan_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("qr_codes_workspace_idx").on(table.workspaceId)]
);

// Release v1.1 Phase 4: Bulk CSV Prospect Seeder & Instagram Business Auto-Sync
export const prospectImportBatches = pgTable(
  "prospect_import_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    createdByAdminId: text("created_by_admin_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    batchTag: text("batch_tag").notNull(),
    grantPlan: planTierEnum("grant_plan").notNull().default("PRO"),
    grantDays: integer("grant_days").notNull().default(180),
    totalRows: integer("total_rows").notNull().default(0),
    createdCount: integer("created_count").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    status: bulkImportStatusEnum("status").notNull().default("QUEUED"),
    rowsReport: jsonb("rows_report").$type<BulkProspectRowReport[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    index("prospect_import_batches_status_idx").on(table.status),
    index("prospect_import_batches_created_at_idx").on(table.createdAt),
  ]
);

export const instagramConnections = pgTable(
  "instagram_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    profileId: uuid("profile_id")
      .notNull()
      .unique()
      .references(() => profiles.id, { onDelete: "cascade" }),
    igUserId: text("ig_user_id").notNull(),
    igUsername: text("ig_username").notNull(),
    accessTokenEnc: text("access_token_enc").notNull(),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }).notNull(),
    autoSyncEnabled: boolean("auto_sync_enabled").notNull().default(true),
    syncBlockId: uuid("sync_block_id").references(() => blocks.id, { onDelete: "set null" }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("instagram_connections_workspace_idx").on(table.workspaceId),
    index("instagram_connections_token_expires_idx").on(table.tokenExpiresAt),
  ]
);

// Release v1.2 Phase 1: Public REST API (/api/v1/*) & Scoped API Keys
export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    scopes: text("scopes").array().notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("api_keys_workspace_revoked_idx").on(table.workspaceId, table.revokedAt),
  ]
);

// Release v1.2 Phase 2: ESP Integrations & Automated Lead Sync
export const espConnections = pgTable(
  "esp_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    profileId: uuid("profile_id").references(() => profiles.id, { onDelete: "cascade" }),
    provider: espProviderEnum("provider").notNull(),
    label: text("label").notNull(),
    isEnabled: boolean("is_enabled").notNull().default(true),
    secretEnc: text("secret_enc").notNull(),
    secretHint: text("secret_hint").notNull(),
    config: jsonb("config").$type<EspConnectionConfig>().notNull(),
    syncFormSubmissions: boolean("sync_form_submissions").notNull().default(true),
    syncLeadGates: boolean("sync_lead_gates").notNull().default(true),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastError: text("last_error"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("esp_connections_workspace_enabled_idx").on(table.workspaceId, table.isEnabled),
    index("esp_connections_profile_idx").on(table.profileId),
  ]
);

export const espDeliveryLogs = pgTable(
  "esp_delivery_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => espConnections.id, { onDelete: "cascade" }),
    submissionId: uuid("submission_id").references(() => formSubmissions.id, {
      onDelete: "set null",
    }),
    status: espDeliveryStatusEnum("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    httpStatus: integer("http_status"),
    errorMessage: text("error_message"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("esp_delivery_logs_conn_submission_uidx").on(
      table.connectionId,
      table.submissionId
    ),
    index("esp_delivery_logs_conn_created_idx").on(table.connectionId, table.createdAt),
    index("esp_delivery_logs_created_idx").on(table.createdAt),
  ]
);

// Release v1.2 Phase 3: AI Studio & Visitor AI Chat
export const aiEditSessions = pgTable(
  "ai_edit_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    profileId: uuid("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    prompt: text("prompt").notNull(),
    status: aiEditSessionStatusEnum("status").notNull().default("PREVIEW"),
    summary: text("summary").notNull(),
    beforeSnapshot: jsonb("before_snapshot").$type<AiProfileSnapshot>().notNull(),
    proposedPatch: jsonb("proposed_patch").$type<AiProfilePatch>().notNull(),
    diffEntries: jsonb("diff_entries").$type<AiDiffEntry[]>().notNull().default([]),
    model: text("model").notNull(),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("ai_edit_sessions_profile_created_idx").on(table.profileId, table.createdAt),
    index("ai_edit_sessions_workspace_created_idx").on(table.workspaceId, table.createdAt),
    index("ai_edit_sessions_created_idx").on(table.createdAt),
  ]
);

export const aiUsageLedger = pgTable(
  "ai_usage_ledger",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    profileId: uuid("profile_id").references(() => profiles.id, { onDelete: "set null" }),
    feature: aiFeatureEnum("feature").notNull(),
    model: text("model").notNull(),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    totalTokens: integer("total_tokens").notNull().default(0),
    periodKey: text("period_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("ai_usage_ledger_workspace_period_idx").on(table.workspaceId, table.periodKey),
    index("ai_usage_ledger_created_idx").on(table.createdAt),
  ]
);




