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
  CustomStyles,
  ProfileSettings,
  SeoConfig,
  ThemeConfig,
} from "@/lib/schemas/bio";

export const userRoleEnum = pgEnum("user_role", ["USER", "ADMIN"]);
export const planTierEnum = pgEnum("plan_tier", ["STARTER", "PRO"]);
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
    subscriptionStatus: subscriptionStatusEnum("subscription_status")
      .notNull()
      .default("TRIALING"),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }).notNull(),
    graceEndsAt: timestamp("grace_ends_at", { withTimezone: true }),
    dodoCustomerId: text("dodo_customer_id"),
    dodoSubscriptionId: text("dodo_subscription_id"),
    profileLimit: integer("profile_limit").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Enforces 1 owned workspace per user in v1.0 to prevent promo stacking
    uniqueIndex("workspaces_owner_id_unique_idx").on(table.ownerId),
    index("workspaces_access_expires_at_idx").on(table.accessExpiresAt),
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
    liteLinkIds: uuid("lite_link_ids").array().notNull().default([]),
    isNoindex: boolean("is_noindex").notNull().default(true),
    isSuspended: boolean("is_suspended").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("profiles_workspace_id_idx").on(table.workspaceId)]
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
    data: jsonb("data").$type<BlockData>().notNull(),
    customStyles: jsonb("custom_styles").$type<CustomStyles>(),
    isHidden: boolean("is_hidden").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("blocks_profile_order_idx").on(table.profileId, table.orderKey)]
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
