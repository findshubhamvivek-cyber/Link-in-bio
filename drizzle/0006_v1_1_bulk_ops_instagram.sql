CREATE TYPE "public"."bulk_import_status" AS ENUM('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED');--> statement-breakpoint
ALTER TYPE "public"."prospect_status" ADD VALUE 'REVERSED';--> statement-breakpoint
CREATE TABLE "instagram_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"ig_user_id" text NOT NULL,
	"ig_username" text NOT NULL,
	"access_token_enc" text NOT NULL,
	"token_expires_at" timestamp with time zone NOT NULL,
	"auto_sync_enabled" boolean DEFAULT true NOT NULL,
	"sync_block_id" uuid,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instagram_connections_profile_id_unique" UNIQUE("profile_id")
);
--> statement-breakpoint
CREATE TABLE "prospect_import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_by_admin_id" text NOT NULL,
	"batch_tag" text NOT NULL,
	"grant_plan" "plan_tier" DEFAULT 'PRO' NOT NULL,
	"grant_days" integer DEFAULT 180 NOT NULL,
	"total_rows" integer DEFAULT 0 NOT NULL,
	"created_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"status" "bulk_import_status" DEFAULT 'QUEUED' NOT NULL,
	"rows_report" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "instagram_connections" ADD CONSTRAINT "instagram_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instagram_connections" ADD CONSTRAINT "instagram_connections_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instagram_connections" ADD CONSTRAINT "instagram_connections_sync_block_id_blocks_id_fk" FOREIGN KEY ("sync_block_id") REFERENCES "public"."blocks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prospect_import_batches" ADD CONSTRAINT "prospect_import_batches_created_by_admin_id_users_id_fk" FOREIGN KEY ("created_by_admin_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "instagram_connections_workspace_idx" ON "instagram_connections" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "instagram_connections_token_expires_idx" ON "instagram_connections" USING btree ("token_expires_at");--> statement-breakpoint
CREATE INDEX "prospect_import_batches_status_idx" ON "prospect_import_batches" USING btree ("status");--> statement-breakpoint
CREATE INDEX "prospect_import_batches_created_at_idx" ON "prospect_import_batches" USING btree ("created_at");