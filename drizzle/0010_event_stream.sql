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
-- An id stored by another server and still ahead of this one's: readers have passed every id this
-- transaction could be given, so it gets 0, which stops them until the ids are rebuilt. One
-- statement, so that the newest id and the snapshot belong together.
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
	FROM (SELECT max("xid") AS newest FROM "public"."audit_event_xid") AS stored,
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
-- Erasures the sink had still to ship again.
INSERT INTO "audit_event_xid" ("xid", "seq", "erasure")
SELECT e.xmin::text::bigint, e."seq", true
FROM "audit_event" e
WHERE e.xmin::text::bigint > (SELECT max(b."cursor_xid") FROM "audit_batch" b)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "audit_event_xid" ENABLE TRIGGER audit_event_xid_forbid_write;
--> statement-breakpoint
DELETE FROM "setting" WHERE "key" = 'auditsink.attested_at';
