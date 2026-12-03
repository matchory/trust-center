CREATE TABLE "posture_statement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"status" text DEFAULT 'none' NOT NULL,
	"link_kind" text DEFAULT 'none' NOT NULL,
	"link_document_id" uuid,
	"link_section" text,
	"link_url" text,
	"published" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posture_statement_slug_unique" UNIQUE("slug"),
	CONSTRAINT "posture_statement_status_check" CHECK ("posture_statement"."status" IN ('none', 'current', 'on_request')),
	CONSTRAINT "posture_statement_link_kind_check" CHECK ("posture_statement"."link_kind" IN ('none', 'document', 'section', 'url')),
	CONSTRAINT "posture_statement_link_section_check" CHECK ("posture_statement"."link_section" IS NULL OR "posture_statement"."link_section" IN ('documents', 'controls', 'subprocessors', 'faq', 'updates')),
	CONSTRAINT "posture_statement_link_consistency_check" CHECK (("posture_statement"."link_section" IS NULL OR "posture_statement"."link_kind" = 'section')
				AND ("posture_statement"."link_url" IS NULL OR "posture_statement"."link_kind" = 'url')
				AND ("posture_statement"."link_document_id" IS NULL OR "posture_statement"."link_kind" = 'document')
				AND ("posture_statement"."link_kind" <> 'section' OR "posture_statement"."link_section" IS NOT NULL)
				AND ("posture_statement"."link_kind" <> 'url' OR "posture_statement"."link_url" IS NOT NULL)),
	CONSTRAINT "posture_statement_link_url_check" CHECK ("posture_statement"."link_url" IS NULL OR "posture_statement"."link_url" LIKE 'https://%')
);
--> statement-breakpoint
CREATE TABLE "posture_statement_translation" (
	"statement_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"label" text NOT NULL,
	"statement" text NOT NULL,
	CONSTRAINT "posture_statement_translation_statement_id_locale_pk" PRIMARY KEY("statement_id","locale")
);
--> statement-breakpoint
ALTER TABLE "posture_statement" ADD CONSTRAINT "posture_statement_link_document_id_document_id_fk" FOREIGN KEY ("link_document_id") REFERENCES "public"."document"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posture_statement_translation" ADD CONSTRAINT "posture_statement_translation_statement_id_posture_statement_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."posture_statement"("id") ON DELETE cascade ON UPDATE no action;