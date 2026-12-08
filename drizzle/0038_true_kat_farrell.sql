CREATE TABLE "scim_user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_name" text NOT NULL,
	"external_id" text,
	"display_name" text,
	"active" boolean DEFAULT true NOT NULL,
	"staff_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_token" DROP CONSTRAINT "api_token_capabilities_check";--> statement-breakpoint
ALTER TABLE "staff_user" ADD COLUMN "idp_username" text;--> statement-breakpoint
ALTER TABLE "scim_user" ADD CONSTRAINT "scim_user_staff_user_id_staff_user_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scim_user_user_name_idx" ON "scim_user" USING btree (lower("user_name"));--> statement-breakpoint
CREATE UNIQUE INDEX "scim_user_staff_user_idx" ON "scim_user" USING btree ("staff_user_id");--> statement-breakpoint
CREATE INDEX "staff_user_idp_username_idx" ON "staff_user" USING btree (lower("idp_username"));--> statement-breakpoint
ALTER TABLE "api_token" ADD CONSTRAINT "api_token_capabilities_check" CHECK ("api_token"."capabilities" <@ ARRAY['activity:read', 'facts:write', 'scim:write']::text[]);