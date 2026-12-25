CREATE TYPE "public"."custom_domain_status" AS ENUM('PENDING_DNS', 'PENDING_SSL', 'ACTIVE', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."custom_domain_target" AS ENUM('PROFILE', 'SHORTLINK');--> statement-breakpoint
CREATE TYPE "public"."qr_target_type" AS ENUM('PROFILE', 'BLOCK', 'SHORTLINK', 'CUSTOM_URL');--> statement-breakpoint
ALTER TYPE "public"."analytics_event_type" ADD VALUE 'SHORTLINK_CLICK';--> statement-breakpoint
ALTER TYPE "public"."analytics_event_type" ADD VALUE 'QR_SCAN';--> statement-breakpoint
CREATE TABLE "custom_domains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid,
	"hostname" "citext" NOT NULL,
	"target_type" "custom_domain_target" DEFAULT 'PROFILE' NOT NULL,
	"status" "custom_domain_status" DEFAULT 'PENDING_DNS' NOT NULL,
	"ssl_status" text DEFAULT 'initializing' NOT NULL,
	"cf_hostname_id" text,
	"txt_name" text,
	"txt_value" text,
	"cname_target" text NOT NULL,
	"last_checked_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_domains_hostname_unique" UNIQUE("hostname")
);
--> statement-breakpoint
CREATE TABLE "qr_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid,
	"short_link_id" uuid,
	"name" text NOT NULL,
	"is_dynamic" boolean DEFAULT true NOT NULL,
	"short_code" "citext",
	"target_type" "qr_target_type" DEFAULT 'PROFILE' NOT NULL,
	"destination_url" text NOT NULL,
	"design" jsonb NOT NULL,
	"scan_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qr_codes_short_code_unique" UNIQUE("short_code")
);
--> statement-breakpoint
CREATE TABLE "short_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid,
	"domain_id" uuid,
	"code" "citext" NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"destination_url" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"click_count" integer DEFAULT 0 NOT NULL,
	"last_verdict" "link_verdict" DEFAULT 'SAFE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "custom_domains" ADD CONSTRAINT "custom_domains_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_domains" ADD CONSTRAINT "custom_domains_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qr_codes" ADD CONSTRAINT "qr_codes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qr_codes" ADD CONSTRAINT "qr_codes_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qr_codes" ADD CONSTRAINT "qr_codes_short_link_id_short_links_id_fk" FOREIGN KEY ("short_link_id") REFERENCES "public"."short_links"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_domain_id_custom_domains_id_fk" FOREIGN KEY ("domain_id") REFERENCES "public"."custom_domains"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "custom_domains_workspace_idx" ON "custom_domains" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "custom_domains_status_idx" ON "custom_domains" USING btree ("status");--> statement-breakpoint
CREATE INDEX "qr_codes_workspace_idx" ON "qr_codes" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "short_links_domain_code_uidx" ON "short_links" USING btree ("domain_id","code") WHERE "short_links"."domain_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "short_links_platform_code_uidx" ON "short_links" USING btree ("code") WHERE "short_links"."domain_id" IS NULL;--> statement-breakpoint
CREATE INDEX "short_links_workspace_idx" ON "short_links" USING btree ("workspace_id");