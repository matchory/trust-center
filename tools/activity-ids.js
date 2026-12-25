// Imports only `postgres`: this runs in the distroless image, which carries no application source.
import { randomBytes } from 'node:crypto';

/**
 * @typedef {{ status: 'current'; events: number }
 *   | { status: 'rebuilt'; events: number; generation: string }} RebuildResult
 */

const NEWEST = `greatest(
	(SELECT max(xid) FROM audit_event_xid),
	(SELECT max(cursor_xid) FROM audit_batch),
	(SELECT max(cursor_xid) FROM event_endpoint)
)`;

// An id or a cursor at or above the next id came from another server, and 0 is what the insert
// trigger stores while one is. `pg_snapshot_xmax`, because `pg_current_xact_id()` would assign this
// transaction an id.
export const ACTIVITY_IDS_FIT = `
	SELECT (
		coalesce((SELECT min(xid) FROM audit_event_xid) > 0, true)
		AND coalesce(
			${NEWEST} < pg_snapshot_xmax(pg_current_snapshot())::text::bigint + audit_event_xid_offset(),
			true
		)
	)::text AS fit
`;

export const ACTIVITY_IDS_COMPLETE = `
	SELECT (
		(SELECT count(*) FROM audit_event) = (SELECT count(*) FROM audit_event_xid WHERE NOT erasure)
	)::text AS complete
`;

// Every later audit write queues behind a waiting lock request, so the rebuild gives up early.
export const LOCK_TIMEOUT_SECONDS = 5;

export const REBUILT_ACTION = 'activity_ids.rebuilt';

/**
 * Makes every new id follow all stored ones, and gives events that have none a place at the end.
 * Stored ids never change: the sink's batches are ranges of them, and every reader's cursor is one.
 * A new generation refuses the cursors held outside the database.
 *
 * @param {import('postgres').Sql} sql
 * @param {{ force?: boolean }} [options]
 * @returns {Promise<RebuildResult>}
 */
export async function rebuildActivityIds(sql, { force = false } = {}) {
	return /** @type {Promise<RebuildResult>} */ (
		sql.begin(async (tx) => {
			await tx.unsafe(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT_SECONDS}s'`);
			await tx`LOCK TABLE audit_event IN SHARE ROW EXCLUSIVE MODE`;

			const [state] = await tx.unsafe(ACTIVITY_IDS_FIT);
			const [counted] = await tx.unsafe(ACTIVITY_IDS_COMPLETE);
			const [count] = await tx`SELECT count(*)::text AS events FROM audit_event`;
			const events = Number(count?.events);
			const fit = state?.fit === 'true' && counted?.complete === 'true';
			if (fit && !force) return { status: 'current', events };

			// 63 bits to fit the column, and never zero, which reads as "never rebuilt".
			const generation = (
				randomBytes(8).readBigUInt64BE() & 0x7fff_ffff_ffff_ffffn || 1n
			).toString();
			await tx`
				INSERT INTO audit_event_xid_generation (generation) VALUES (${generation}::bigint)
				ON CONFLICT (id) DO UPDATE SET generation = EXCLUDED.generation
			`;

			if (!fit) {
				await tx.unsafe(`
					UPDATE audit_event_xid_generation
					SET xid_offset = greatest(xid_offset, ${NEWEST})
				`);
				await tx`ALTER TABLE audit_event_xid DISABLE TRIGGER audit_event_xid_forbid_write`;
				await tx`
					UPDATE audit_event_xid
					SET xid = pg_current_xact_id()::text::bigint + audit_event_xid_offset()
					WHERE xid = 0
				`;
				await tx`
					INSERT INTO audit_event_xid (xid, seq)
					SELECT pg_current_xact_id()::text::bigint + audit_event_xid_offset(), e.seq
					FROM audit_event e
					WHERE NOT EXISTS (
						SELECT 1 FROM audit_event_xid x WHERE x.seq = e.seq AND NOT x.erasure
					)
					ON CONFLICT (xid, seq) DO UPDATE SET erasure = false
				`;
				await tx`ALTER TABLE audit_event_xid ENABLE TRIGGER audit_event_xid_forbid_write`;
			}

			// A string: the number is larger than a JSON parser keeps exactly.
			await tx`
				INSERT INTO audit_event (actor_type, action, meta)
				VALUES ('system', ${REBUILT_ACTION}, ${tx.json({ events, generation })})
			`;

			return { status: 'rebuilt', events, generation };
		})
	);
}
