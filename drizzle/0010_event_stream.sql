ALTER TABLE "event_endpoint" RENAME COLUMN "cursor_xmin" TO "cursor_xid";--> statement-breakpoint
ALTER TABLE "audit_batch" RENAME COLUMN "cursor_xmin" TO "cursor_xid";--> statement-breakpoint
ALTER TABLE "audit_batch" RENAME COLUMN "prev_cursor_xmin" TO "prev_cursor_xid";--> statement-breakpoint
ALTER TABLE "audit_batch" DROP CONSTRAINT "audit_batch_cursor_key";--> statement-breakpoint
ALTER TABLE "audit_event_xid" ADD COLUMN "erasure" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_event_xid_generation" ADD COLUMN "xid_offset" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_batch" ADD CONSTRAINT "audit_batch_cursor_key" UNIQUE("cursor_xid","cursor_seq");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_batch_require_monotonic() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
	max_xid bigint;
	max_seq bigint;
BEGIN
	SELECT b."cursor_xid", b."cursor_seq" INTO max_xid, max_seq
	FROM "audit_batch" b
	ORDER BY b."cursor_xid" DESC, b."cursor_seq" DESC
	LIMIT 1;

	IF max_xid IS NULL THEN
		max_xid := 0;
		max_seq := 0;
	END IF;

	IF (NEW."prev_cursor_xid", NEW."prev_cursor_seq") IS DISTINCT FROM (max_xid, max_seq) THEN
		RAISE EXCEPTION 'audit_batch cursor chain broken: prev (%,%) does not match current head (%,%)',
			NEW."prev_cursor_xid", NEW."prev_cursor_seq", max_xid, max_seq;
	END IF;

	IF (NEW."cursor_xid", NEW."cursor_seq") <= (max_xid, max_seq) THEN
		RAISE EXCEPTION 'audit_batch cursor must advance: (%,%) is not above (%,%)',
			NEW."cursor_xid", NEW."cursor_seq", max_xid, max_seq;
	END IF;

	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION audit_event_xid_offset() RETURNS bigint
    LANGUAGE sql STABLE
    AS $$
	SELECT coalesce((SELECT "xid_offset" FROM "public"."audit_event_xid_generation"), 0);
$$;
--> statement-breakpoint
-- The furthest place anything has stored: an event, a batch of the sink or an endpoint's cursor.
CREATE FUNCTION audit_event_xid_newest() RETURNS bigint
    LANGUAGE sql STABLE
    AS $$
	SELECT coalesce(greatest(
		(SELECT max("xid") FROM "public"."audit_event_xid"),
		(SELECT max("cursor_xid") FROM "public"."audit_batch"),
		(SELECT max("cursor_xid") FROM "public"."event_endpoint")
	), 0);
$$;
--> statement-breakpoint
-- A place stored by another server and still ahead of this one's: a reader may have passed every id
-- this transaction could be given, so it gets 0, which stops them until the ids are rebuilt. One
-- statement, so that the newest place and the snapshot belong together.
CREATE FUNCTION audit_event_own_xid() RETURNS bigint
    LANGUAGE sql
    AS $$
	SELECT CASE
		WHEN stored.newest > own.xid
			AND stored.newest >= pg_snapshot_xmax(pg_current_snapshot())::text::bigint
				+ "public".audit_event_xid_offset()
		THEN 0
		ELSE own.xid
	END
	FROM (SELECT "public".audit_event_xid_newest() AS newest) AS stored,
		(SELECT pg_current_xact_id()::text::bigint + "public".audit_event_xid_offset() AS xid) AS own;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_event_record_xid() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
	own_xid bigint := "public".audit_event_own_xid();
BEGIN
	INSERT INTO "public"."audit_event_xid" ("xid", "seq")
	SELECT own_xid, "seq" FROM inserted;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION audit_event_record_erasure() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
	own_xid bigint := "public".audit_event_own_xid();
BEGIN
	INSERT INTO "public"."audit_event_xid" ("xid", "seq", "erasure")
	SELECT own_xid, n."seq", true
	FROM cleared n
	JOIN original o ON o."seq" = n."seq"
	WHERE (n."ip", n."ua", n."actor_id") IS DISTINCT FROM (o."ip", o."ua", o."actor_id")
	ON CONFLICT DO NOTHING;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_event_record_erasure AFTER UPDATE ON audit_event REFERENCING OLD TABLE AS original NEW TABLE AS cleared FOR EACH STATEMENT EXECUTE FUNCTION audit_event_record_erasure();
--> statement-breakpoint
-- Cursors name a stored event from here on.
UPDATE "event_endpoint" AS e SET ("cursor_xid", "cursor_seq") = (
	SELECT coalesce(max(last."xid"), 0), coalesce(max(last."seq"), 0)
	FROM (
		SELECT x."xid", x."seq" FROM "audit_event_xid" x
		WHERE (x."xid", x."seq") <= (e."cursor_xid", e."cursor_seq")
		ORDER BY x."xid" DESC, x."seq" DESC
		LIMIT 1
	) AS last
);
--> statement-breakpoint
ALTER TABLE "audit_event_xid" DISABLE TRIGGER audit_event_xid_forbid_write;
--> statement-breakpoint
-- Every row an erasure has cleared is shipped once more, after all that is cut already. Which of them
-- the sink has shipped corrected cannot be told: only `xmin` said so, a batch can end inside an
-- erasure or wait to be shipped, and a load from a dump rewrites it. A second copy does no harm.
INSERT INTO "audit_event_xid" ("xid", "seq", "erasure")
SELECT own.xid, e."seq", true
FROM "audit_event" e, (SELECT audit_event_own_xid() AS xid) AS own
WHERE EXISTS (SELECT 1 FROM "audit_batch")
	AND e."actor_id" IS NULL AND e."ip" IS NULL AND e."ua" IS NULL
	AND CASE
		WHEN e."actor_type" = 'requester' THEN
			(e."action" = 'document.downloaded' AND e."meta" ->> 'tier' = 'public') IS NOT TRUE
		WHEN e."actor_type" = 'system' AND e."subject_type" = 'requester' THEN EXISTS (
			SELECT 1 FROM "requester" r
			WHERE r."id"::text = e."subject_id" AND r."purged_at" IS NOT NULL
		)
		WHEN e."actor_type" = 'system' AND e."subject_type" = 'access_request' THEN NOT EXISTS (
			SELECT 1 FROM "access_request" q
			LEFT JOIN "requester" r ON r."id" = q."requester_id"
			WHERE q."id"::text = e."subject_id" AND r."purged_at" IS NULL
		)
		ELSE false
	END;
--> statement-breakpoint
ALTER TABLE "audit_event_xid" ENABLE TRIGGER audit_event_xid_forbid_write;
--> statement-breakpoint
DELETE FROM "setting" WHERE "key" = 'auditsink.attested_at';
