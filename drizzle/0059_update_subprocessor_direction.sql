-- What each post announces about the subprocessors it names (owner decision
-- 2026-12-21). Hand-extended: drizzle-kit emits the column as NOT NULL at
-- once, which fails on any existing link, so it is added nullable, filled, and
-- only then made NOT NULL.
--
-- The backfill reads each existing link the way notice coverage read it until
-- now, by where the post's date falls against the subprocessor's dates:
--   - on or after the subprocessor's end: the removal (the only link the old
--     rule credited to the removal);
--   - anything else: the addition. That includes a post between the start and
--     the end (the old rule's addition window), a post before the start (an
--     announcement ahead of the start, which the old rule could not credit and
--     the new one does), and a subprocessor with no end at all.
-- A draft post has no date, so its moment is when it was written
-- (`created_at`): a draft written after the end is about the removal. A person
-- can change any of these in the update's editor.
ALTER TABLE "update_post_subprocessor" ADD COLUMN "direction" text;--> statement-breakpoint
UPDATE "update_post_subprocessor" AS link
SET "direction" = CASE
	WHEN s."ended_at" IS NOT NULL AND coalesce(p."published_at", p."created_at") >= s."ended_at"
		THEN 'removed'
	ELSE 'added'
END
FROM "update_post" AS p, "subprocessor" AS s
WHERE p."id" = link."post_id" AND s."id" = link."subprocessor_id";--> statement-breakpoint
ALTER TABLE "update_post_subprocessor" ALTER COLUMN "direction" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "update_post_subprocessor" ADD CONSTRAINT "update_post_subprocessor_direction_check" CHECK ("update_post_subprocessor"."direction" IN ('added', 'removed'));
