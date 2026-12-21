// The rebuild of `audit_event_xid` after a restore or a move to another
// database server, shared by tools/rebuild-activity-ids.js and its tests.
// Plain JavaScript importing only `postgres`, for the reason tools/migrate.js
// gives: it runs in the distroless image, which carries no application source.
import { randomBytes } from 'node:crypto';

/**
 * @typedef {{ status: 'absent' }
 *   | { status: 'current'; events: number }
 *   | { status: 'rebuilt'; events: number; generation: string }} RebuildResult
 */

/**
 * Whether the stored ids fit this database server, as one row: `fit` is the
 * text `true` or `false`. One statement, so one snapshot answers every part.
 *
 * They do not fit when an id is at or above the next one this server will give
 * out (no transaction here can have written it, so it came from a server that
 * had counted further), or when an event has no id (a dump taken without this
 * table's rows, or a data-only restore that loaded both tables with triggers
 * off).
 *
 * Shared with the application (src/lib/server/rest/activity.ts), which refuses
 * to serve `/api/v2/activity` on ids this statement calls unfit: the question
 * the operator's command asks and the one the reader asks must be the same
 * one, or the reader withholds a ledger the command calls sound. The snapshot's
 * `xmax` and not `pg_current_xact_id()`, because asking the latter of a
 * transaction that has no id yet gives it one.
 *
 * The two counts read both tables whole. That is paid once per process by the
 * application, and once per run here.
 */
export const ACTIVITY_IDS_FIT = `
	SELECT (
		coalesce(
			(SELECT max(xid) FROM audit_event_xid)
				< pg_snapshot_xmax(pg_current_snapshot())::text::bigint,
			true
		)
		AND (SELECT count(*) FROM audit_event) = (SELECT count(*) FROM audit_event_xid)
	)::text AS fit
`;

/**
 * How long the rebuild waits for its table locks. A lock request that waits
 * makes every later audit write queue behind it, so against a running
 * application the rebuild gives up rather than hold the application up for as
 * long as some other transaction stays open.
 */
export const LOCK_TIMEOUT_SECONDS = 5;

/**
 * The event a rebuild leaves in the ledger. Not declared in the application's
 * `META_KEYS`: that registry is checked against the call sites in `src/`, and
 * this file cannot import it. Its `meta` is the two keys written below.
 */
export const REBUILT_ACTION = 'activity_ids.rebuilt';

/**
 * Re-derives every audit event's transaction id when the stored ids no longer
 * fit this database server.
 *
 * `/api/v2/activity` reads an event only once its id is below the oldest
 * running transaction, and resumes after the last id a consumer was given. The
 * ids are numbers from the server that wrote them. A dump restored into
 * another server, or a logical-replication move, keeps them while the new
 * server counts from its own position: when that is lower, the restored
 * history stays above the horizon and is never read, and every new event gets
 * an id below the restored ones.
 *
 * **When it rewrites, every event gets this transaction's id**, so the ledger
 * reads in `seq` order and every event written afterwards sorts after it. All
 * the rows are committed by now, so the late-commit guarantee the ids exist
 * for has nothing left to protect among them. The old ids' order cannot be
 * kept instead: distinct ids below the new server's position may not exist in
 * the numbers needed.
 *
 * **It rewrites only when it has to**, unless `force` is set: when
 * `ACTIVITY_IDS_FIT` says the ids do not fit. Otherwise the ids already work
 * and a cursor issued on them stays valid, so a second run, or a run after a
 * move that needed none, changes nothing. `force` is for a database put back
 * to an earlier moment, where the ids fit and the cursors issued since that
 * moment do not: nothing in the database says so, and the rewrite is what
 * invalidates them.
 *
 * **Every rewrite takes a new generation** (`audit_event_xid_generation`), in
 * the same transaction, so a cursor issued on the old ids is refused instead
 * of passing over events. A random number, for the reason the schema gives.
 *
 * **Every rewrite is recorded**, as one `activity_ids.rebuilt` event inserted
 * into `audit_event` like any other, after the guard is back: the insert
 * trigger gives it this transaction's id, the same as every rewritten row, and
 * its `seq` places it last.
 *
 * The table's write guard (drizzle/0043) is switched off for the rewrite and on
 * again inside one transaction, so a failure part-way leaves the guard and the
 * old rows exactly as they were. `audit_event` is locked first, in the order an
 * insert takes the two tables, so events written meanwhile wait rather than
 * deadlock, and for no longer than `LOCK_TIMEOUT_SECONDS`.
 *
 * @param {import('postgres').Sql} sql
 * @param {{ force?: boolean }} [options]
 * @returns {Promise<RebuildResult>}
 */
export async function rebuildActivityIds(sql, { force = false } = {}) {
	return /** @type {Promise<RebuildResult>} */ (
		sql.begin(async (tx) => {
			const [table] = await tx`SELECT to_regclass('audit_event_xid') IS NOT NULL AS present`;
			// Older than migration 0043: that migration derives the ids from the
			// restored rows itself when the application next starts.
			if (!table?.present) return { status: 'absent' };

			await tx.unsafe(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT_SECONDS}s'`);
			await tx`LOCK TABLE audit_event IN SHARE ROW EXCLUSIVE MODE`;
			await tx`LOCK TABLE audit_event_xid IN ACCESS EXCLUSIVE MODE`;

			const [state] = await tx.unsafe(ACTIVITY_IDS_FIT);
			const [count] = await tx`SELECT count(*)::text AS events FROM audit_event`;
			const events = Number(count?.events);
			if (state?.fit === 'true' && !force) return { status: 'current', events };

			// 63 bits, so it fits the column, and never zero, which is what a
			// database that has had no rebuild reads as.
			const generation = (
				randomBytes(8).readBigUInt64BE() & 0x7fff_ffff_ffff_ffffn || 1n
			).toString();

			await tx`ALTER TABLE audit_event_xid DISABLE TRIGGER audit_event_xid_forbid_write`;
			await tx`ALTER TABLE audit_event_xid DISABLE TRIGGER audit_event_xid_forbid_truncate`;
			await tx`TRUNCATE audit_event_xid`;
			await tx`
				INSERT INTO audit_event_xid (xid, seq)
				SELECT pg_current_xact_id()::text::bigint, seq FROM audit_event
			`;
			await tx`ALTER TABLE audit_event_xid ENABLE TRIGGER audit_event_xid_forbid_write`;
			await tx`ALTER TABLE audit_event_xid ENABLE TRIGGER audit_event_xid_forbid_truncate`;

			await tx`
				INSERT INTO audit_event_xid_generation (generation) VALUES (${generation}::bigint)
				ON CONFLICT (id) DO UPDATE SET generation = EXCLUDED.generation
			`;
			// The generation as a string: it outruns the integers a JSON parser
			// keeps exactly, and `meta` is published as it is stored.
			await tx`
				INSERT INTO audit_event (actor_type, action, meta)
				VALUES ('system', ${REBUILT_ACTION}, ${tx.json({ events, generation })})
			`;

			return { status: 'rebuilt', events, generation };
		})
	);
}
