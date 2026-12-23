CREATE TYPE "public"."coupon_status" AS ENUM('AVAILABLE', 'REDEEMED', 'REVOKED');--> statement-breakpoint
CREATE TYPE "public"."promo_grant_source" AS ENUM('CLAIM', 'COUPON');--> statement-breakpoint
CREATE TYPE "public"."prospect_status" AS ENUM('CREATED', 'PREVIEW_VIEWED', 'CLAIMED', 'OPTED_OUT', 'EXPIRED_RECYCLED');--> statement-breakpoint
CREATE TABLE "claim_email_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"email" "citext" NOT NULL,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"verified_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" "citext" NOT NULL,
	"batch_tag" text DEFAULT 'default' NOT NULL,
	"plan_granted" "plan_tier" DEFAULT 'PRO' NOT NULL,
	"duration_days" integer DEFAULT 180 NOT NULL,
	"max_redemptions" integer DEFAULT 1 NOT NULL,
	"redeemed_count" integer DEFAULT 0 NOT NULL,
	"status" "coupon_status" DEFAULT 'AVAILABLE' NOT NULL,
	"redeem_by" timestamp with time zone,
	"created_by_admin_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupons_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "promo_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"source" "promo_grant_source" NOT NULL,
	"claim_id" uuid,
	"coupon_id" uuid,
	"user_id" text NOT NULL,
	"plan" "plan_tier" NOT NULL,
	"duration_days" integer NOT NULL,
	"granted_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prospect_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_token_hash" text NOT NULL,
	"preview_token_hash" text NOT NULL,
	"profile_id" uuid,
	"prospect_slug" "citext" NOT NULL,
	"batch_tag" text DEFAULT 'default' NOT NULL,
	"grant_plan" "plan_tier" DEFAULT 'PRO' NOT NULL,
	"grant_days" integer DEFAULT 180 NOT NULL,
	"source_url" text,
	"created_by_admin_id" text NOT NULL,
	"preview_views" integer DEFAULT 0 NOT NULL,
	"status" "prospect_status" DEFAULT 'CREATED' NOT NULL,
	"claimed_by_user_id" text,
	"claimed_workspace_id" uuid,
	"claimed_at" timestamp with time zone,
	"opted_out_at" timestamp with time zone,
	"recycled_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prospect_claims_claim_token_hash_unique" UNIQUE("claim_token_hash"),
	CONSTRAINT "prospect_claims_preview_token_hash_unique" UNIQUE("preview_token_hash")
);
--> statement-breakpoint
CREATE TABLE "prospect_opt_outs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug_hash" text NOT NULL,
	"source_hash" text,
	"opted_out_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prospect_opt_outs_slug_hash_unique" UNIQUE("slug_hash")
);
--> statement-breakpoint
CREATE TABLE "templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" "citext" NOT NULL,
	"name" text NOT NULL,
	"niche" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"snapshot" jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "templates_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "waitlist_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" "citext" NOT NULL,
	"source" text DEFAULT 'organic_signup' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waitlist_entries_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "claim_email_codes" ADD CONSTRAINT "claim_email_codes_claim_id_prospect_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."prospect_claims"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_admin_id_users_id_fk" FOREIGN KEY ("created_by_admin_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_grants" ADD CONSTRAINT "promo_grants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_grants" ADD CONSTRAINT "promo_grants_claim_id_prospect_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."prospect_claims"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_grants" ADD CONSTRAINT "promo_grants_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_grants" ADD CONSTRAINT "promo_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prospect_claims" ADD CONSTRAINT "prospect_claims_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prospect_claims" ADD CONSTRAINT "prospect_claims_created_by_admin_id_users_id_fk" FOREIGN KEY ("created_by_admin_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prospect_claims" ADD CONSTRAINT "prospect_claims_claimed_by_user_id_users_id_fk" FOREIGN KEY ("claimed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prospect_claims" ADD CONSTRAINT "prospect_claims_claimed_workspace_id_workspaces_id_fk" FOREIGN KEY ("claimed_workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "claim_email_codes_claim_email_idx" ON "claim_email_codes" USING btree ("claim_id","email");--> statement-breakpoint
CREATE INDEX "coupons_batch_tag_idx" ON "coupons" USING btree ("batch_tag");--> statement-breakpoint
CREATE INDEX "coupons_status_idx" ON "coupons" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "promo_grants_workspace_id_unique_idx" ON "promo_grants" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "promo_grants_user_id_idx" ON "promo_grants" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "prospect_claims_status_expires_idx" ON "prospect_claims" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "prospect_claims_batch_tag_idx" ON "prospect_claims" USING btree ("batch_tag");--> statement-breakpoint
CREATE INDEX "prospect_claims_profile_id_idx" ON "prospect_claims" USING btree ("profile_id");--> statement-breakpoint
CREATE INDEX "prospect_opt_outs_source_hash_idx" ON "prospect_opt_outs" USING btree ("source_hash");