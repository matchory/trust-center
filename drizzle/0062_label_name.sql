-- A label's display name. Hand-extended: a NOT NULL column cannot be added to
-- a table that has rows, so existing labels take their key as their name
-- first; an operator renames them under Labels.
ALTER TABLE "label" ADD COLUMN "name" text;--> statement-breakpoint
UPDATE "label" SET "name" = "key";--> statement-breakpoint
ALTER TABLE "label" ALTER COLUMN "name" SET NOT NULL;
