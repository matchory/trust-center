// Imports only `postgres`: this runs in the distroless image, which carries no application source.
import { randomBytes } from 'node:crypto';

/**
 * @typedef {{ status: 'absent' }
 *   | { status: 'current'; events: number }
 *   | { status: 'rebuilt'; events: number; generation: string }} RebuildResult
 */

// An id at or above the next one came from another server. `pg_snapshot_xmax`, because
// `pg_current_xact_id()` would assign this transaction an id.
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

// Every later audit write queues behind a waiting lock request, so the rebuild gives up early.
export const LOCK_TIMEOUT_SECONDS = 5;

export const REBUILT_ACTION = 'activity_ids.rebuilt';

/**
 * Ids restored from another server can lie above this one's counter, where `/api/v2/activity` never
 * reads them. Every event gets this transaction's id, and a new generation refuses the old cursors.
 *
 * @param {import('postgres').Sql} sql
 * @param {{ force?: boolean }} [options]
 * @returns {Promise<RebuildResult>}
 */
export async function rebuildActivityIds(sql, { force = false } = {}) {
	return /** @type {Promise<RebuildResult>} */ (
		sql.begin(async (tx) => {
			const [table] = await tx`SELECT to_regclass('audit_event_xid') IS NOT NULL AS present`;
			if (!table?.present) return { status: 'absent' };

			await tx.unsafe(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT_SECONDS}s'`);
			await tx`LOCK TABLE audit_event IN SHARE ROW EXCLUSIVE MODE`;
			await tx`LOCK TABLE audit_event_xid IN ACCESS EXCLUSIVE MODE`;

			const [state] = await tx.unsafe(ACTIVITY_IDS_FIT);
			const [count] = await tx`SELECT count(*)::text AS events FROM audit_event`;
			const events = Number(count?.events);
			if (state?.fit === 'true' && !force) return { status: 'current', events };

			// 63 bits to fit the column, and never zero, which reads as "never rebuilt".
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
			// A string: the number is larger than a JSON parser keeps exactly.
			await tx`
				INSERT INTO audit_event (actor_type, action, meta)
				VALUES ('system', ${REBUILT_ACTION}, ${tx.json({ events, generation })})
			`;

			return { status: 'rebuilt', events, generation };
		})
	);
}
