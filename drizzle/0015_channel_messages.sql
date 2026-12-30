CREATE TABLE "channel_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"endpoint_id" uuid,
	"kind" text NOT NULL,
	"channel_id" text NOT NULL,
	"message_id" text NOT NULL,
	"conversation_id" text,
	"audit_seq" bigint NOT NULL,
	"requester_id" uuid NOT NULL,
	"open_request_id" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_message_place_key" UNIQUE("kind","channel_id","message_id"),
	CONSTRAINT "channel_message_kind_check" CHECK ("channel_message"."kind" IN ('slack', 'teams')),
	CONSTRAINT "channel_message_conversation_check" CHECK (("channel_message"."kind" = 'teams') = ("channel_message"."conversation_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_endpoint_id_event_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."event_endpoint"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_requester_id_requester_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."requester"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_open_request_id_access_request_id_fk" FOREIGN KEY ("open_request_id") REFERENCES "public"."access_request"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_message_requester_idx" ON "channel_message" USING btree ("requester_id");--> statement-breakpoint
CREATE INDEX "channel_message_open_idx" ON "channel_message" USING btree ("open_request_id") WHERE "channel_message"."open_request_id" IS NOT NULL;