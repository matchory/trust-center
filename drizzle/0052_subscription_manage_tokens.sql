CREATE TABLE "subscription_manage_token" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"subscription_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "subscription" DROP CONSTRAINT "subscription_manage_token_unique";--> statement-breakpoint
ALTER TABLE "subscription" DROP CONSTRAINT "subscription_manage_token_check";--> statement-breakpoint
ALTER TABLE "subscription_manage_token" ADD CONSTRAINT "subscription_manage_token_subscription_id_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscription"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subscription_manage_token_subscription_idx" ON "subscription_manage_token" USING btree ("subscription_id");--> statement-breakpoint
-- Hand-added: every link already mailed keeps working, now matched by its digest.
INSERT INTO "subscription_manage_token" ("token_hash", "subscription_id")
SELECT encode(sha256(convert_to("manage_token", 'UTF8')), 'hex'), "id"
FROM "subscription"
WHERE "manage_token" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription" DROP COLUMN "manage_token";