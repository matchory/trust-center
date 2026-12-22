ALTER TABLE "subprocessor" ADD COLUMN "domain" text;--> statement-breakpoint
ALTER TABLE "subprocessor" ADD COLUMN "logo_storage_key" text;--> statement-breakpoint
ALTER TABLE "subprocessor" ADD COLUMN "logo_content_type" text;--> statement-breakpoint
ALTER TABLE "subprocessor" ADD COLUMN "logo_sha256" text;--> statement-breakpoint
ALTER TABLE "subprocessor" ADD COLUMN "logo_source" text;--> statement-breakpoint
ALTER TABLE "subprocessor" ADD CONSTRAINT "subprocessor_logo_source_check" CHECK ("subprocessor"."logo_source" IN ('uploaded', 'fetched'));--> statement-breakpoint
ALTER TABLE "subprocessor" ADD CONSTRAINT "subprocessor_logo_complete_check" CHECK (("subprocessor"."logo_storage_key" IS NULL) = ("subprocessor"."logo_content_type" IS NULL)
			AND ("subprocessor"."logo_storage_key" IS NULL) = ("subprocessor"."logo_sha256" IS NULL)
			AND ("subprocessor"."logo_storage_key" IS NULL) = ("subprocessor"."logo_source" IS NULL));