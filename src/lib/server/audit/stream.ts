import { sql } from 'drizzle-orm';
import { ACTIVITY_IDS_COMPLETE, ACTIVITY_IDS_FIT } from '../../../../tools/activity-ids.js';
import type { SQL } from 'drizzle-orm';
import type { Db } from '../db';

/** A place in `audit_event_xid`, the one order every reader of the log follows. */
export interface StreamPosition {
	xid: bigint;
	seq: bigint;
}

export const STREAM_START: StreamPosition = { xid: 0n, seq: 0n };

export class ActivityIdsUnfit extends Error {
	constructor() {
		super(
			'the activity ids do not fit this database server, which was restored from a dump or moved: no event is read until an operator runs `docker compose run --rm app tools/rebuild-activity-ids.js` (docs/self-hosting.md §6)'
		);
	}
}

async function idsFollow(db: Db): Promise<boolean> {
	const [row] = (await db.execute(sql.raw(ACTIVITY_IDS_FIT))) as unknown as { fit: string }[];
	return row!.fit === 'true';
}

/** Keyed by handle, so a second database is checked for itself. */
const complete = new WeakSet<Db>();

/**
 * Also counts events without an id, once per handle, as only a restore can leave some. Pass the
 * long-lived handle: every transaction is a new one, and the count scans the log.
 */
export async function activityIdsFit(db: Db): Promise<boolean> {
	if (!(await idsFollow(db))) return false;
	if (complete.has(db)) return true;

	const [row] = (await db.execute(sql.raw(ACTIVITY_IDS_COMPLETE))) as unknown as {
		complete: string;
	}[];
	if (row!.complete !== 'true') return false;

	complete.add(db);
	return true;
}

export async function assertActivityIdsFit(db: Db): Promise<void> {
	if (!(await activityIdsFit(db))) throw new ActivityIdsUnfit();
}

/**
 * Every entry below it is final: `seq` is assigned at INSERT and visible at COMMIT, so what an open
 * transaction wrote can still appear among entries already read.
 */
export async function currentHorizon(db: Db): Promise<bigint> {
	const rows = (await db.execute(sql`
		SELECT (pg_snapshot_xmin(pg_current_snapshot())::text::bigint + audit_event_xid_offset())::text
			AS horizon
	`)) as unknown as { horizon: string }[];

	return BigInt(rows[0]!.horizon);
}

/**
 * The horizon to read below. Throws rather than let a reader pass over events. Call it before the
 * transaction records an event of its own, whose id would look like one from another server.
 */
export async function openStream(db: Db): Promise<bigint> {
	if (!(await idsFollow(db))) throw new ActivityIdsUnfit();

	return currentHorizon(db);
}

/**
 * Where a reader starts that wants no history: always a stored event, so no later id is below it.
 * Throws while the ids do not fit: events written since then get their place only from the rebuild.
 */
export async function streamHead(db: Db): Promise<StreamPosition> {
	const horizon = await openStream(db);
	const [last] = (await db.execute(sql`
		SELECT xid::text AS xid, seq::text AS seq FROM audit_event_xid WHERE xid < ${horizon}
		ORDER BY audit_event_xid.xid DESC, audit_event_xid.seq DESC
		LIMIT 1
	`)) as unknown as { xid: string; seq: string }[];

	return last ? { xid: BigInt(last.xid), seq: BigInt(last.seq) } : STREAM_START;
}

/**
 * `columns` reads the event as `e` and its place as `x`. An erasure places an event again, with its
 * personal columns cleared: only a reader that must correct a copy asks for those.
 */
export function selectEvents(
	columns: SQL,
	range: {
		after: StreamPosition;
		upTo: { horizon: bigint } | { through: StreamPosition };
		erasures: boolean;
		where?: SQL;
		limit?: number;
	}
): SQL {
	const { after, upTo } = range;

	return sql`
		SELECT ${columns}
		FROM audit_event_xid x
		JOIN audit_event e ON e.seq = x.seq
		WHERE (x.xid, x.seq) > (${after.xid}, ${after.seq})
		  AND ${
				'horizon' in upTo
					? sql`x.xid < ${upTo.horizon}`
					: sql`(x.xid, x.seq) <= (${upTo.through.xid}, ${upTo.through.seq})`
			}
		  ${range.erasures ? sql`` : sql`AND NOT x.erasure`}
		  ${range.where ? sql`AND ${range.where}` : sql``}
		-- Qualified: a bare name would sort by an output column cast to text, '1000' before '990'.
		ORDER BY x.xid, x.seq
		${range.limit === undefined ? sql`` : sql`LIMIT ${range.limit}`}
	`;
}
