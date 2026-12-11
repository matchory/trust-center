-- Hand-written: rows written before the constraint are put in normal form
-- first. Where a normal and a non-normal spelling of one fact (pattern and
-- label) both exist, normalising would collide with
-- domain_label_pattern_label_unique, so the non-normal duplicates go: the
-- normal row is kept, or, where there is none, the oldest spelling. Nothing
-- references domain_label, so the delete reaches no other table; the deleted
-- row's asserted_by and asserted_at go with it, as a re-assertion of a held
-- label never changes them either.
DELETE FROM "domain_label" AS "duplicate"
USING "domain_label" AS "kept"
WHERE "duplicate"."label_id" = "kept"."label_id"
	AND lower(btrim("duplicate"."pattern")) = lower(btrim("kept"."pattern"))
	AND "duplicate"."id" <> "kept"."id"
	AND "duplicate"."pattern" <> lower(btrim("duplicate"."pattern"))
	AND (
		"kept"."pattern" = lower(btrim("kept"."pattern"))
		OR ("kept"."asserted_at", "kept"."id") < ("duplicate"."asserted_at", "duplicate"."id")
	);--> statement-breakpoint
UPDATE "domain_label" SET "pattern" = lower(btrim("pattern")) WHERE "pattern" <> lower(btrim("pattern"));--> statement-breakpoint
ALTER TABLE "domain_label" ADD CONSTRAINT "domain_label_pattern_normal" CHECK ("domain_label"."pattern" = lower(btrim("domain_label"."pattern")));
