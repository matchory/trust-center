-- Hand-extended: `NOT NULL` at once would fail on an existing link, so the column is filled first.
--
-- A link reads as the notice coverage read it until now: a post dated on or after the subprocessor's
-- end announced its removal, any other its addition. A draft counts from when it was written.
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
