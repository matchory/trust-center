CREATE TABLE "api_token_label" (
	"token_id" uuid NOT NULL,
	"label_id" uuid NOT NULL,
	CONSTRAINT "api_token_label_token_id_label_id_pk" PRIMARY KEY("token_id","label_id")
);
--> statement-breakpoint
CREATE TABLE "domain_label" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pattern" text NOT NULL,
	"label_id" uuid NOT NULL,
	"asserted_by" uuid NOT NULL,
	"asserted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "domain_label_pattern_label_unique" UNIQUE("pattern","label_id")
);
--> statement-breakpoint
CREATE TABLE "label" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "label_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "access_rule" ADD COLUMN "required_label_id" uuid;--> statement-breakpoint
ALTER TABLE "api_token_label" ADD CONSTRAINT "api_token_label_token_id_api_token_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."api_token"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_token_label" ADD CONSTRAINT "api_token_label_label_id_label_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."label"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domain_label" ADD CONSTRAINT "domain_label_label_id_label_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."label"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domain_label" ADD CONSTRAINT "domain_label_asserted_by_api_token_id_fk" FOREIGN KEY ("asserted_by") REFERENCES "public"."api_token"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_rule" ADD CONSTRAINT "access_rule_required_label_id_label_id_fk" FOREIGN KEY ("required_label_id") REFERENCES "public"."label"("id") ON DELETE restrict ON UPDATE no action;