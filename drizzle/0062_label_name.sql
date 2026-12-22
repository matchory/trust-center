-- By hand: a label that exists starts with its key as its name.
ALTER TABLE "label" ADD COLUMN "name" text;--> statement-breakpoint
UPDATE "label" SET "name" = "key";--> statement-breakpoint
ALTER TABLE "label" ALTER COLUMN "name" SET NOT NULL;
