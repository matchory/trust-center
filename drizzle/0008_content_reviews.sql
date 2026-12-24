CREATE TABLE "review_reminder" (
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"overdue" boolean NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_reminder_pk" PRIMARY KEY("subject_type","subject_id","due_at","overdue"),
	CONSTRAINT "review_reminder_subject_type_check" CHECK ("review_reminder"."subject_type" IN ('certification', 'document', 'control', 'subprocessor'))
);
--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "review_interval_days" integer;--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "reviewed_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "control" ADD COLUMN "owner_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "control" ADD COLUMN "review_interval_days" integer;--> statement-breakpoint
ALTER TABLE "control" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "control" ADD COLUMN "reviewed_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "control" ADD COLUMN "content_changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "certification" ADD COLUMN "review_interval_days" integer;--> statement-breakpoint
ALTER TABLE "certification" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "certification" ADD COLUMN "reviewed_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "subprocessor" ADD COLUMN "owner_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "subprocessor" ADD COLUMN "review_interval_days" integer;--> statement-breakpoint
ALTER TABLE "subprocessor" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subprocessor" ADD COLUMN "reviewed_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "subprocessor" ADD COLUMN "content_changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_reviewed_by_staff_id_staff_user_id_fk" FOREIGN KEY ("reviewed_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control" ADD CONSTRAINT "control_owner_staff_id_staff_user_id_fk" FOREIGN KEY ("owner_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control" ADD CONSTRAINT "control_reviewed_by_staff_id_staff_user_id_fk" FOREIGN KEY ("reviewed_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certification" ADD CONSTRAINT "certification_reviewed_by_staff_id_staff_user_id_fk" FOREIGN KEY ("reviewed_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subprocessor" ADD CONSTRAINT "subprocessor_owner_staff_id_staff_user_id_fk" FOREIGN KEY ("owner_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subprocessor" ADD CONSTRAINT "subprocessor_reviewed_by_staff_id_staff_user_id_fk" FOREIGN KEY ("reviewed_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
UPDATE "control" SET "content_changed_at" = "updated_at";--> statement-breakpoint
UPDATE "subprocessor" SET "content_changed_at" = "updated_at";
