CREATE TYPE "public"."esp_delivery_status" AS ENUM('PENDING', 'DELIVERED', 'FAILED', 'SKIPPED');--> statement-breakpoint
CREATE TYPE "public"."esp_provider" AS ENUM('MAILCHIMP', 'KIT', 'BEEHIIV', 'WEBHOOK');--> statement-breakpoint
CREATE TABLE "esp_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid,
	"provider" "esp_provider" NOT NULL,
	"label" text NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"secret_enc" text NOT NULL,
	"secret_hint" text NOT NULL,
	"config" jsonb NOT NULL,
	"sync_form_submissions" boolean DEFAULT true NOT NULL,
	"sync_lead_gates" boolean DEFAULT true NOT NULL,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "esp_delivery_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"submission_id" uuid,
	"status" "esp_delivery_status" DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"http_status" integer,
	"error_message" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "esp_connections" ADD CONSTRAINT "esp_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "esp_connections" ADD CONSTRAINT "esp_connections_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "esp_delivery_logs" ADD CONSTRAINT "esp_delivery_logs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "esp_delivery_logs" ADD CONSTRAINT "esp_delivery_logs_connection_id_esp_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."esp_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "esp_delivery_logs" ADD CONSTRAINT "esp_delivery_logs_submission_id_form_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."form_submissions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "esp_connections_workspace_enabled_idx" ON "esp_connections" USING btree ("workspace_id","is_enabled");--> statement-breakpoint
CREATE INDEX "esp_connections_profile_idx" ON "esp_connections" USING btree ("profile_id");--> statement-breakpoint
CREATE UNIQUE INDEX "esp_delivery_logs_conn_submission_uidx" ON "esp_delivery_logs" USING btree ("connection_id","submission_id");--> statement-breakpoint
CREATE INDEX "esp_delivery_logs_conn_created_idx" ON "esp_delivery_logs" USING btree ("connection_id","created_at");--> statement-breakpoint
CREATE INDEX "esp_delivery_logs_created_idx" ON "esp_delivery_logs" USING btree ("created_at");