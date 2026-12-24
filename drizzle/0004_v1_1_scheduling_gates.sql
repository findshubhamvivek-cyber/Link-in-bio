ALTER TABLE "blocks" ADD COLUMN "gate_config" jsonb;--> statement-breakpoint
ALTER TABLE "blocks" ADD COLUMN "publish_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "blocks" ADD COLUMN "unpublish_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "blocks_schedule_window_idx" ON "blocks" USING btree ("publish_at","unpublish_at");