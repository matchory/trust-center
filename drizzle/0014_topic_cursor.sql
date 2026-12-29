ALTER TABLE "subscription" DROP CONSTRAINT "subscription_cursor_check";--> statement-breakpoint
DROP INDEX "subscription_last_notified_idx";--> statement-breakpoint
ALTER TABLE "subscription_topic" ADD COLUMN "last_notified_at" timestamp with time zone;--> statement-breakpoint
UPDATE "subscription_topic" t SET "last_notified_at" = coalesce(s."last_notified_at", now()) FROM "subscription" s WHERE s."id" = t."subscription_id";--> statement-breakpoint
ALTER TABLE "subscription_topic" ALTER COLUMN "last_notified_at" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "subscription_topic_cursor_idx" ON "subscription_topic" USING btree ("topic","last_notified_at");--> statement-breakpoint
ALTER TABLE "subscription" DROP COLUMN "last_notified_at";
