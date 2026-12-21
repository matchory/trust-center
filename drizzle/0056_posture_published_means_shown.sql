-- Hand-written (console editor spec, "Posture statements: published means
-- shown"). Until now the home page showed the first six published statements
-- by position, then slug, and a seventh published one was simply not shown.
-- From here a published statement is a shown one: posture.update and
-- posture.reorder refuse a seventh.
--
-- Those past the sixth are unpublished. In every language where the first
-- six all have text, the home page does not change. Where one of them has
-- none, the portal skipped it and a statement past the sixth filled its place
-- there; that statement is no longer shown. Each gets an audit event,
-- written as the system and with the action a withdrawal has always had,
-- plus the reason, so the change is on the record and in the statement's own
-- history. The version moves with the flag, so a pending agent action read
-- from the old row fails as stale.
-- The event carries no `name`: the label is per locale, and which locale is
-- the default is configuration a migration cannot read; the ledger names the
-- statement by its slug instead.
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

-- One position per statement: the shown ones first, in their home-page order,
-- then the rest in the order the console listed them. Ties broke by slug until
-- now, so renaming a statement could reorder the home page; with distinct
-- positions only posture.reorder and a publish (which appends) place one. The
-- order is not the version (a reorder never moves it), so `updated_at` stays.
UPDATE "posture_statement" AS "statement"
SET "position" = "numbered"."place" - 1
FROM (
	SELECT "id", row_number() OVER (ORDER BY "published" DESC, "position", "slug") AS "place"
	FROM "posture_statement"
) AS "numbered"
WHERE "statement"."id" = "numbered"."id" AND "statement"."position" <> "numbered"."place" - 1;
