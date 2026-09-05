CREATE TABLE "api_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"lookup" text NOT NULL,
	"token_hash" text NOT NULL,
	"capabilities" text[] NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "api_token_lookup_unique" UNIQUE("lookup"),
	CONSTRAINT "api_token_capabilities_check" CHECK ("api_token"."capabilities" <@ ARRAY['activity:read', 'facts:write']::text[]),
	CONSTRAINT "api_token_capabilities_nonempty" CHECK (cardinality("api_token"."capabilities") >= 1)
);
--> statement-breakpoint
CREATE TABLE "api_token_read" (
	"token_id" uuid NOT NULL,
	"day" date NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"first_seq" bigint,
	"last_seq" bigint,
	CONSTRAINT "api_token_read_token_id_day_pk" PRIMARY KEY("token_id","day")
);
--> statement-breakpoint
ALTER TABLE "api_token" ADD CONSTRAINT "api_token_created_by_staff_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_token_read" ADD CONSTRAINT "api_token_read_token_id_api_token_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."api_token"("id") ON DELETE no action ON UPDATE no action;