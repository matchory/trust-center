CREATE TABLE "expiry_reminder" (
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"valid_until" timestamp with time zone NOT NULL,
	"days_before" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expiry_reminder_pk" PRIMARY KEY("subject_type","subject_id","valid_until","days_before"),
	CONSTRAINT "expiry_reminder_subject_type_check" CHECK ("expiry_reminder"."subject_type" IN ('certification', 'document_file'))
);
--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "owner_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "certification" ADD COLUMN "owner_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "certification" ADD COLUMN "content_changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_owner_staff_id_staff_user_id_fk" FOREIGN KEY ("owner_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certification" ADD CONSTRAINT "certification_owner_staff_id_staff_user_id_fk" FOREIGN KEY ("owner_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
UPDATE "certification" SET "content_changed_at" = "updated_at";
