ALTER TABLE "certification" ALTER COLUMN "issuer" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "document_category" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "control_group" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;