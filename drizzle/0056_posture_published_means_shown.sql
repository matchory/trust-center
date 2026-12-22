-- The version moves with the flag, so a pending request read from the old row fails as stale.
WITH "ranked" AS (
	SELECT "id", row_number() OVER (ORDER BY "position", "slug") AS "place"
	FROM "posture_statement"
	WHERE "published"
), "withdrawn" AS (
	UPDATE "posture_statement" AS "statement"
	SET "published" = false, "updated_at" = now()
	FROM "ranked"
	WHERE "statement"."id" = "ranked"."id" AND "ranked"."place" > 6
	RETURNING "statement"."id", "statement"."slug"
)
INSERT INTO "audit_event" ("actor_type", "actor_id", "action", "subject_type", "subject_id", "meta")
SELECT 'system', NULL, 'posture.updated', 'posture_statement', "id"::text,
	jsonb_build_object('slug', "slug", 'published', false, 'reason', 'home_page_limit')
FROM "withdrawn";--> statement-breakpoint

-- Distinct positions: ties were broken by slug, so a rename could reorder the home page.
UPDATE "posture_statement" AS "statement"
SET "position" = "numbered"."place" - 1
FROM (
	SELECT "id", row_number() OVER (ORDER BY "published" DESC, "position", "slug") AS "place"
	FROM "posture_statement"
) AS "numbered"
WHERE "statement"."id" = "numbered"."id" AND "statement"."position" <> "numbered"."place" - 1;
