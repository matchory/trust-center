// The rebuild of `audit_event_xid` after a restore or a move to another
// database server, shared by tools/rebuild-activity-ids.js and its tests.
// Plain JavaScript importing only `postgres`, for the reason tools/migrate.js
// gives: it runs in the distroless image, which carries no application source.

/**
 * @typedef {{ status: 'absent' }
 *   | { status: 'current'; events: number }
 *   | { status: 'rebuilt'; events: number }} RebuildResult
 */

/**
 * Re-derives every audit event's transaction id when the stored ids no longer
 * fit this database server.
 *
 * `/api/v1/activity` reads an event only once its id is below the oldest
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
 * **It rewrites only when it has to**: when an id is at or above this
 * transaction's own, or when the counts disagree (a dump taken without this
 * table's rows, or a data-only restore that loaded both tables with triggers
 * off). Otherwise the ids already work and a cursor issued on them stays
 * valid, so a second run, or a run after a restore that needed none, changes
 * nothing.
 *
 * The table's write guard (drizzle/0043) is switched off for the rewrite and on
 * again inside one transaction, so a failure part-way leaves the guard and the
 * old rows exactly as they were. `audit_event` is locked first, in the order an
 * insert takes the two tables, so events written meanwhile wait rather than
 * deadlock.
 *
 * @param {import('postgres').Sql} sql
 * @returns {Promise<RebuildResult>}
 */
export async function rebuildActivityIds(sql) {
	return /** @type {Promise<RebuildResult>} */ (
		sql.begin(async (tx) => {
			const [table] = await tx`SELECT to_regclass('audit_event_xid') IS NOT NULL AS present`;
			// Older than migration 0043: that migration derives the ids from the
			// restored rows itself when the application next starts.
			if (!table?.present) return { status: 'absent' };

			await tx`LOCK TABLE audit_event IN SHARE ROW EXCLUSIVE MODE`;
			await tx`LOCK TABLE audit_event_xid IN ACCESS EXCLUSIVE MODE`;

			const [state] = await tx`
				SELECT pg_current_xact_id()::text AS own,
				       (SELECT max(xid) FROM audit_event_xid)::text AS highest,
				       (SELECT count(*) FROM audit_event)::text AS events,
				       (SELECT count(*) FROM audit_event_xid)::text AS ids
			`;
			const own = BigInt(state?.own);
			const events = Number(state?.events);
			const fits =
				state?.events === state?.ids && (state?.highest === null || BigInt(state?.highest) < own);
			if (fits) return { status: 'current', events };

			await tx`ALTER TABLE audit_event_xid DISABLE TRIGGER audit_event_xid_forbid_write`;
			await tx`ALTER TABLE audit_event_xid DISABLE TRIGGER audit_event_xid_forbid_truncate`;
			await tx`TRUNCATE audit_event_xid`;
			await tx`INSERT INTO audit_event_xid (xid, seq) SELECT ${own.toString()}::bigint, seq FROM audit_event`;
			await tx`ALTER TABLE audit_event_xid ENABLE TRIGGER audit_event_xid_forbid_write`;
			await tx`ALTER TABLE audit_event_xid ENABLE TRIGGER audit_event_xid_forbid_truncate`;

			return { status: 'rebuilt', events };
		})
	);
}
