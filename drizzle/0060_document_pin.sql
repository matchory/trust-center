ALTER TABLE "document" ADD COLUMN "pin_position" integer;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_pin_position_check" CHECK ("document"."pin_position" >= 0);--> statement-breakpoint
-- Hand-extended (console editor spec, "Documents: an explicit pin"). Until now
-- the home page showed the first five documents of the documents page: those
-- published in a listed tier (`portalDocument()`), in the page's order
-- (category position, category slug, document position, document slug),
-- skipping, per language, a document with no title there or in the default
-- language and a category with no name there or in the default language.
-- From here it shows the pinned documents that are published, in pin order.
--
-- So that it looks the same the day this ships, the first five by that rule
-- are pinned, in that order. Which language is the default is configuration
-- this file cannot read, so a document counts if it has a title in any
-- language and its category a name in any. In every language where each of
-- those five has a title (there or in the default language) and its category
-- a name, the home page does not change. Where one of them had none, the
-- portal skipped it and a document past the fifth took its place there; that
-- one is no longer on the home page, and is still on the documents page.
-- A pin is not part of a document's version, so `updated_at` stays.
UPDATE "document" AS "pinned"
SET "pin_position" = "ranked"."place" - 1
FROM (
	SELECT "document"."id", row_number() OVER (
		ORDER BY "document_category"."position", "document_category"."slug",
			"document"."position", "document"."slug"
	) AS "place"
	FROM "document"
	INNER JOIN "document_category" ON "document_category"."id" = "document"."category_id"
	WHERE "document"."status" = 'published'
		AND "document"."tier" IN ('public', 'request', 'nda')
		AND EXISTS (
			SELECT 1 FROM "document_translation"
			WHERE "document_translation"."document_id" = "document"."id"
		)
		AND EXISTS (
			SELECT 1 FROM "document_category_translation"
			WHERE "document_category_translation"."category_id" = "document_category"."id"
		)
) AS "ranked"
WHERE "pinned"."id" = "ranked"."id" AND "ranked"."place" <= 5;
