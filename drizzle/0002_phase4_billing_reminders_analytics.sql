CREATE TYPE "public"."analytics_event_type" AS ENUM('VIEW', 'CLICK', 'LITE_REFERRAL');--> statement-breakpoint
CREATE TYPE "public"."analytics_page_mode" AS ENUM('FULL', 'LITE');--> statement-breakpoint
CREATE TYPE "public"."billing_interval" AS ENUM('MONTHLY', 'YEARLY');--> statement-breakpoint
CREATE TYPE "public"."notification_status" AS ENUM('PENDING', 'SENT', 'FAILED', 'SKIPPED');--> statement-breakpoint
CREATE TABLE "analytics_hourly_rollups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_id" uuid NOT NULL,
	"bucket_hour" timestamp with time zone NOT NULL,
	"event_type" "analytics_event_type" NOT NULL,
	"block_key" text DEFAULT '' NOT NULL,
	"page_mode" "analytics_page_mode" DEFAULT 'FULL' NOT NULL,
	"referrer_host" text DEFAULT 'direct' NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"webhook_id" text NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_webhook_events_webhook_id_unique" UNIQUE("webhook_id")
);
--> statement-breakpoint
CREATE TABLE "subscription_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"cycle_end_date" text NOT NULL,
	"milestone" text NOT NULL,
	"status" "notification_status" DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"provider_message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "tracking_pixels" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "marketing_unsubscribed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "billing_interval" "billing_interval";--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "billing_currency" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "dispute_flagged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "referred_by_slug" "citext";--> statement-breakpoint
ALTER TABLE "analytics_hourly_rollups" ADD CONSTRAINT "analytics_hourly_rollups_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_notifications" ADD CONSTRAINT "subscription_notifications_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "analytics_hourly_rollup_key_uidx" ON "analytics_hourly_rollups" USING btree ("profile_id","bucket_hour","event_type","block_key","page_mode","referrer_host");--> statement-breakpoint
CREATE INDEX "analytics_hourly_profile_bucket_idx" ON "analytics_hourly_rollups" USING btree ("profile_id","bucket_hour");--> statement-breakpoint
CREATE UNIQUE INDEX "sub_notif_workspace_cycle_milestone_uidx" ON "subscription_notifications" USING btree ("workspace_id","cycle_end_date","milestone");--> statement-breakpoint
CREATE INDEX "sub_notif_status_updated_idx" ON "subscription_notifications" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "workspaces_dodo_sub_idx" ON "workspaces" USING btree ("dodo_subscription_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "analytics_events" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"profile_id" uuid NOT NULL,
	"event_type" "public"."analytics_event_type" NOT NULL,
	"block_id" uuid,
	"page_mode" "public"."analytics_page_mode" DEFAULT 'FULL' NOT NULL,
	"referrer_host" text DEFAULT 'direct' NOT NULL,
	"country_code" text,
	"device_type" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("id", "occurred_at"),
	CONSTRAINT "analytics_events_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action
) PARTITION BY RANGE ("occurred_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "analytics_events_profile_occurred_idx" ON "analytics_events" USING btree ("profile_id", "occurred_at");--> statement-breakpoint
DO $$
DECLARE
	m_offset integer;
	p_start timestamptz;
	p_end timestamptz;
	p_name text;
BEGIN
	FOR m_offset IN -1..3 LOOP
		p_start := (date_trunc('month', now() AT TIME ZONE 'UTC') + (m_offset || ' months')::interval) AT TIME ZONE 'UTC';
		p_end := (date_trunc('month', now() AT TIME ZONE 'UTC') + ((m_offset + 1) || ' months')::interval) AT TIME ZONE 'UTC';
		p_name := 'analytics_events_' || to_char(p_start AT TIME ZONE 'UTC', 'YYYY_MM');
		EXECUTE format(
			'CREATE TABLE IF NOT EXISTS %I PARTITION OF "analytics_events" FOR VALUES FROM (%L) TO (%L)',
			p_name,
			p_start,
			p_end
		);
	END LOOP;
END $$;