-- By hand: a document that exists keeps the date the portal shows for it.
ALTER TABLE "document" ADD COLUMN "content_changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
UPDATE "document" SET "content_changed_at" = "updated_at";
