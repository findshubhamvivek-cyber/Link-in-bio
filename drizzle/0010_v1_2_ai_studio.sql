CREATE TYPE "public"."ai_edit_session_status" AS ENUM('PREVIEW', 'APPLIED', 'UNDONE', 'DISCARDED');--> statement-breakpoint
CREATE TYPE "public"."ai_feature" AS ENUM('PAGE_EDITOR', 'WORDMARK', 'VISITOR_CHAT');--> statement-breakpoint
CREATE TABLE "ai_edit_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"created_by_user_id" text,
	"prompt" text NOT NULL,
	"status" "ai_edit_session_status" DEFAULT 'PREVIEW' NOT NULL,
	"summary" text NOT NULL,
	"before_snapshot" jsonb NOT NULL,
	"proposed_patch" jsonb NOT NULL,
	"diff_entries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"model" text NOT NULL,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL,
	"applied_at" timestamp with time zone,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_usage_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid,
	"feature" "ai_feature" NOT NULL,
	"model" text NOT NULL,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL,
	"total_tokens" integer DEFAULT 0 NOT NULL,
	"period_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_edit_sessions" ADD CONSTRAINT "ai_edit_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_edit_sessions" ADD CONSTRAINT "ai_edit_sessions_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_edit_sessions" ADD CONSTRAINT "ai_edit_sessions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage_ledger" ADD CONSTRAINT "ai_usage_ledger_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage_ledger" ADD CONSTRAINT "ai_usage_ledger_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_edit_sessions_profile_created_idx" ON "ai_edit_sessions" USING btree ("profile_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_edit_sessions_workspace_created_idx" ON "ai_edit_sessions" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_edit_sessions_created_idx" ON "ai_edit_sessions" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "ai_usage_ledger_workspace_period_idx" ON "ai_usage_ledger" USING btree ("workspace_id","period_key");--> statement-breakpoint
CREATE INDEX "ai_usage_ledger_created_idx" ON "ai_usage_ledger" USING btree ("created_at");