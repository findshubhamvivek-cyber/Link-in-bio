CREATE TYPE "public"."form_submission_source" AS ENUM('FORM', 'LEAD_GATE');--> statement-breakpoint
ALTER TYPE "public"."block_type" ADD VALUE 'FORM';--> statement-breakpoint
ALTER TYPE "public"."block_type" ADD VALUE 'COUNTDOWN';--> statement-breakpoint
ALTER TYPE "public"."block_type" ADD VALUE 'FILE_DOWNLOAD';--> statement-breakpoint
ALTER TYPE "public"."block_type" ADD VALUE 'ANNOUNCE';--> statement-breakpoint
ALTER TYPE "public"."block_type" ADD VALUE 'FAQ';--> statement-breakpoint
ALTER TYPE "public"."block_type" ADD VALUE 'TESTIMONIALS';--> statement-breakpoint
ALTER TYPE "public"."block_type" ADD VALUE 'TIMELINE';--> statement-breakpoint
ALTER TYPE "public"."block_type" ADD VALUE 'RESUME';--> statement-breakpoint
ALTER TYPE "public"."block_type" ADD VALUE 'CALENDAR';--> statement-breakpoint
ALTER TYPE "public"."block_type" ADD VALUE 'QUOTE';--> statement-breakpoint
ALTER TYPE "public"."block_type" ADD VALUE 'MARQUEE';--> statement-breakpoint
ALTER TYPE "public"."block_type" ADD VALUE 'INSTAGRAM';--> statement-breakpoint
CREATE TABLE "form_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_id" uuid NOT NULL,
	"block_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"email" "citext",
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source_type" "form_submission_source" DEFAULT 'FORM' NOT NULL,
	"submitter_ip_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profile_tabs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_id" uuid NOT NULL,
	"slug" "citext" NOT NULL,
	"label" text NOT NULL,
	"order_key" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_visible" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "blocks" ADD COLUMN "tab_id" uuid;--> statement-breakpoint
ALTER TABLE "blocks" ADD COLUMN "file_upload_id" uuid;--> statement-breakpoint
ALTER TABLE "blocks" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "vcard_config" jsonb DEFAULT '{"enabled":false}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "is_private" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "original_filename" text;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_block_id_blocks_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."blocks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_tabs" ADD CONSTRAINT "profile_tabs_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "form_submissions_block_created_idx" ON "form_submissions" USING btree ("block_id","created_at");--> statement-breakpoint
CREATE INDEX "form_submissions_workspace_created_idx" ON "form_submissions" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "profile_tabs_profile_slug_uidx" ON "profile_tabs" USING btree ("profile_id","slug");--> statement-breakpoint
CREATE INDEX "profile_tabs_profile_order_idx" ON "profile_tabs" USING btree ("profile_id","order_key");--> statement-breakpoint
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_tab_id_profile_tabs_id_fk" FOREIGN KEY ("tab_id") REFERENCES "public"."profile_tabs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_file_upload_id_uploads_id_fk" FOREIGN KEY ("file_upload_id") REFERENCES "public"."uploads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "blocks_profile_deleted_idx" ON "blocks" USING btree ("profile_id","deleted_at");