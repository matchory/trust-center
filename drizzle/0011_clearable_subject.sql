CREATE OR REPLACE FUNCTION audit_event_forbid_rewrite() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
	IF NEW."id" IS DISTINCT FROM OLD."id"
		OR NEW."seq" IS DISTINCT FROM OLD."seq"
		OR NEW."at" IS DISTINCT FROM OLD."at"
		OR NEW."actor_type" IS DISTINCT FROM OLD."actor_type"
		OR NEW."action" IS DISTINCT FROM OLD."action"
		OR NEW."subject_type" IS DISTINCT FROM OLD."subject_type"
		OR NEW."request_id" IS DISTINCT FROM OLD."request_id"
		OR NEW."meta" IS DISTINCT FROM OLD."meta"
		OR NEW."actor_grant_id" IS DISTINCT FROM OLD."actor_grant_id"
		OR NEW."actor_client_host" IS DISTINCT FROM OLD."actor_client_host"
		OR NEW."actor_credential_id" IS DISTINCT FROM OLD."actor_credential_id"
	THEN
		RAISE EXCEPTION 'audit_event is append-only: only ip, ua, actor_id and subject_id may change';
	END IF;

	IF NEW."subject_id" IS DISTINCT FROM OLD."subject_id"
		AND (
			NEW."subject_id" IS NOT NULL
			OR OLD."subject_type" IS NULL
			OR OLD."subject_type" NOT IN ('requester', 'nda_acceptance')
		)
	THEN
		RAISE EXCEPTION 'audit_event is append-only: subject_id may only be cleared, and only where it leads to a requester';
	END IF;

	IF (NEW."ip" IS NOT NULL AND NEW."ip" IS DISTINCT FROM OLD."ip")
		OR (NEW."ua" IS NOT NULL AND NEW."ua" IS DISTINCT FROM OLD."ua")
		OR (NEW."actor_id" IS NOT NULL AND NEW."actor_id" IS DISTINCT FROM OLD."actor_id")
	THEN
		RAISE EXCEPTION 'audit_event pseudonymization may only clear ip, ua and actor_id, never rewrite them';
	END IF;

	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_event_record_erasure() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
	own_xid bigint := "public".audit_event_own_xid();
BEGIN
	INSERT INTO "public"."audit_event_xid" ("xid", "seq", "erasure")
	SELECT own_xid, n."seq", true
	FROM cleared n
	JOIN original o ON o."seq" = n."seq"
	WHERE (n."ip", n."ua", n."actor_id", n."subject_id")
		IS DISTINCT FROM (o."ip", o."ua", o."actor_id", o."subject_id")
	ON CONFLICT DO NOTHING;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
-- What a purge clears, for everyone erased before. Through the triggers: they allow exactly this,
-- and have the sink ship each row again.
WITH "purged" AS (
	SELECT "id", "id"::text AS "key" FROM "requester" WHERE "purged_at" IS NOT NULL
)
UPDATE "audit_event" SET
	"actor_id" = CASE WHEN "actor_type" NOT IN ('requester', 'system') THEN "actor_id" END,
	"ip" = CASE WHEN "actor_type" NOT IN ('requester', 'system') THEN "ip" END,
	"ua" = CASE WHEN "actor_type" NOT IN ('requester', 'system') THEN "ua" END,
	"subject_id" = CASE
		WHEN "subject_type" IN ('requester', 'nda_acceptance') THEN NULL
		ELSE "subject_id"
	END
WHERE ("actor_type" = 'requester' AND "actor_id" IN (SELECT "key" FROM "purged"))
	OR ("subject_type" = 'requester' AND "subject_id" IN (SELECT "key" FROM "purged"))
	OR ("subject_type" = 'nda_acceptance' AND "subject_id" IN (
		SELECT a."id"::text FROM "nda_acceptance" a JOIN "purged" p ON p."id" = a."requester_id"
	))
	OR ("actor_type" = 'system' AND "subject_type" = 'access_request' AND "subject_id" IN (
		SELECT r."id"::text FROM "access_request" r JOIN "purged" p ON p."id" = r."requester_id"
	));
--> statement-breakpoint
DELETE FROM "requester_session"
WHERE "requester_id" IN (SELECT "id" FROM "requester" WHERE "purged_at" IS NOT NULL);
