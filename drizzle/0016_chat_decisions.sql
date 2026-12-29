CREATE TABLE "chat_account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_account_user_key" UNIQUE("kind","tenant_id","user_id"),
	CONSTRAINT "chat_account_staff_key" UNIQUE("staff_user_id","kind"),
	CONSTRAINT "chat_account_kind_check" CHECK ("chat_account"."kind" IN ('slack', 'teams'))
);
--> statement-breakpoint
CREATE TABLE "chat_link_code" (
	"staff_user_id" uuid PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "chat_link_code_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
ALTER TABLE "event_endpoint" ADD COLUMN "decisions" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_account" ADD CONSTRAINT "chat_account_staff_user_id_staff_user_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_link_code" ADD CONSTRAINT "chat_link_code_staff_user_id_staff_user_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_endpoint" ADD CONSTRAINT "event_endpoint_decisions_check" CHECK ("event_endpoint"."kind" <> 'webhook' OR "event_endpoint"."decisions" = false);