CREATE TABLE "audit_event_xid" (
	"xid" bigint NOT NULL,
	"seq" bigint NOT NULL,
	CONSTRAINT "audit_event_xid_xid_seq_pk" PRIMARY KEY("xid","seq")
);
--> statement-breakpoint
CREATE TABLE "audit_event_xid_generation" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"generation" bigint NOT NULL,
	CONSTRAINT "audit_event_xid_generation_one_row" CHECK ("audit_event_xid_generation"."id")
);
--> statement-breakpoint

-- Hand-written (backlog ACTIVITY-SCAN). `audit_event_xid` holds, for every
-- audit event, the id of the transaction that inserted it, so
-- /api/v1/activity can page on an index instead of sorting the whole ledger
-- by `xmin`, which cannot be indexed. Why a table rather than a column is on
-- `auditEventXid` in src/lib/server/db/schema/audit.ts: filling a column would
-- UPDATE every row, and the new `xmin` that gives them would make the audit
-- sink and egress fan-out ship the whole history again.
--
-- The trigger comes before the backfill, under a lock that keeps inserts out
-- of audit_event from here to the end of the migration: no insert can land
-- between the two and be missed by both. The lock is the one CREATE TRIGGER
-- and the foreign key below take anyway, taken by name so that the order of
-- the statements after it carries no part of that guarantee.
--
-- `pg_current_xact_id()` is the top-level transaction's id, epoch-extended. A
-- row's `xmin` can be a subtransaction's instead; either keeps the guarantee
-- the readers rest on (a row whose id is below the horizon belongs to a
-- transaction that has ended), and the top-level id is the one the horizon is
-- measured in.
--
-- The table is schema-qualified because a trigger runs under the caller's
-- search_path, and pg_dump's data-only output sets it to empty: unqualified,
-- loading audit_event from such a dump fails inside this function.
LOCK TABLE "audit_event" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint

CREATE FUNCTION "audit_event_record_xid"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO "public"."audit_event_xid" ("xid", "seq")
	SELECT pg_current_xact_id()::text::bigint, "seq" FROM inserted;
	RETURN NULL;
END;
$$;--> statement-breakpoint

CREATE TRIGGER "audit_event_record_xid"
	AFTER INSERT ON "audit_event"
	REFERENCING NEW TABLE AS inserted
	FOR EACH STATEMENT
	EXECUTE FUNCTION "audit_event_record_xid"();--> statement-breakpoint

-- The rows written before this migration take the `xmin` they carry now, in
-- the same 32-bit form the activity API has always put in its cursors, so a
-- cursor issued before the upgrade names the same position after it. A row a
-- requester purge rewrote already carries the purge's `xmin`, as the old
-- cursors saw it. INSERT ... SELECT reads audit_event and writes nothing to it,
-- so no row's `xmin` moves.
INSERT INTO "audit_event_xid" ("xid", "seq")
SELECT xmin::text::bigint, "seq" FROM "audit_event";--> statement-breakpoint

-- After the backfill, so the rows above are checked against audit_event once,
-- together, rather than one lookup and one row lock each while the lock above
-- holds every audit write back.
ALTER TABLE "audit_event_xid" ADD CONSTRAINT "audit_event_xid_seq_audit_event_seq_fk" FOREIGN KEY ("seq") REFERENCES "public"."audit_event"("seq") ON DELETE no action ON UPDATE no action;--> statement-breakpoint

-- Append-only like audit_event itself (drizzle/0003, 0004), and stricter: a
-- row is written only by the trigger above, at depth 2, so no caller can file
-- an event under a transaction id of its choosing — which could place it
-- below a consumer's cursor, where it would never be read.
CREATE FUNCTION "audit_event_xid_forbid_write"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF pg_trigger_depth() > 1 THEN
			RETURN NEW;
		END IF;
		RAISE EXCEPTION 'audit_event_xid is written only by the insert trigger on audit_event';
	END IF;

	RAISE EXCEPTION 'audit_event_xid is append-only: rows cannot be changed or removed';
END;
$$;--> statement-breakpoint

CREATE TRIGGER "audit_event_xid_forbid_write"
	BEFORE INSERT OR UPDATE OR DELETE ON "audit_event_xid"
	FOR EACH ROW
	EXECUTE FUNCTION "audit_event_xid_forbid_write"();--> statement-breakpoint

CREATE TRIGGER "audit_event_xid_forbid_truncate"
	BEFORE TRUNCATE ON "audit_event_xid"
	FOR EACH STATEMENT
	EXECUTE FUNCTION "audit_event_xid_forbid_write"();
