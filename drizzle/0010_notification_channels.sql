ALTER TABLE "event_endpoint" DROP CONSTRAINT "event_endpoint_format_check";--> statement-breakpoint
-- A Teams webhook address cannot become a channel: the bot needs the channel's id.
DELETE FROM "event_endpoint" WHERE "format" = 'teams';--> statement-breakpoint
ALTER TABLE "event_endpoint" ALTER COLUMN "url" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "event_endpoint" ADD COLUMN "kind" text;--> statement-breakpoint
UPDATE "event_endpoint" SET "kind" = 'webhook';--> statement-breakpoint
ALTER TABLE "event_endpoint" ALTER COLUMN "kind" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "event_endpoint" ADD COLUMN "channel_id" text;--> statement-breakpoint
ALTER TABLE "event_endpoint" ADD COLUMN "failing_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "event_endpoint" ADD COLUMN "last_failure_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "event_endpoint" DROP COLUMN "format";--> statement-breakpoint
ALTER TABLE "event_endpoint" DROP COLUMN "last_success_at";--> statement-breakpoint
ALTER TABLE "event_endpoint" ADD CONSTRAINT "event_endpoint_kind_check" CHECK ("event_endpoint"."kind" IN ('webhook', 'slack', 'teams'));--> statement-breakpoint
ALTER TABLE "event_endpoint" ADD CONSTRAINT "event_endpoint_address_check" CHECK (("event_endpoint"."kind" = 'webhook') = ("event_endpoint"."url" IS NOT NULL)
			AND ("event_endpoint"."kind" = 'webhook') = ("event_endpoint"."channel_id" IS NULL));
