ALTER TABLE "document" ADD COLUMN "pin_position" integer;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_pin_position_check" CHECK ("document"."pin_position" >= 0);--> statement-breakpoint
-- Hand-extended: pins what the home page showed until now, the first five listed documents in the
-- documents page's order. The default language is configuration this file cannot read, so a text in
-- any language counts.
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
