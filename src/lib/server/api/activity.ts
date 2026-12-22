import { sql } from 'drizzle-orm';
import { ACTIVITY_IDS_FIT } from '../../../../tools/activity-ids.js';
import { currentHorizon, MAX_LIMIT } from '../audit';
import { WITHHELD_META_KEYS } from '../audit/meta-keys';
import type { SQL } from 'drizzle-orm';
import type { Db } from '../db';

const DEFAULT_LIMIT = 100;

/** Withheld keys are removed in Postgres, not in JavaScript: parsing `meta` would round its numbers. */
const PUBLISHED_META: SQL = (() => {
	const entries = Object.entries(WITHHELD_META_KEYS);
	if (entries.length === 0) return sql`meta::text`;

	let cases = sql`CASE action`;
	for (const [action, keys] of entries) {
		let stripped = sql`meta`;
		for (const key of keys) stripped = sql`${stripped} - ${key}::text`;
		cases = sql`${cases} WHEN ${action}::text THEN ${stripped}`;
	}

	return sql`(${cases} ELSE meta END)::text`;
})();

export interface ActivityRow {
	// A bigserial, which outruns a JS number.
	seq: string;
	at: string;
	action: string;
	actorType: string;
	subjectType: string | null;
	subjectId: string | null;
	requestId: string | null;
	/** Raw jsonb text: the driver parses jsonb numbers into doubles and loses precision. */
	meta: string | null;
}

export interface ActivityPage {
	events: ActivityRow[];
	cursor: string | null;
}

/** Built by hand because `meta` is raw JSON text, spliced in unquoted and never parsed. */
export function serializeActivityPage(page: ActivityPage): string {
	const events = page.events.map(
		(event) =>
			'{' +
			[
				`"seq":${JSON.stringify(event.seq)}`,
				`"at":${JSON.stringify(event.at)}`,
				`"action":${JSON.stringify(event.action)}`,
				`"actorType":${JSON.stringify(event.actorType)}`,
				`"subjectType":${JSON.stringify(event.subjectType)}`,
				`"subjectId":${JSON.stringify(event.subjectId)}`,
				`"requestId":${JSON.stringify(event.requestId)}`,
				`"meta":${event.meta ?? 'null'}`
			].join(',') +
			'}'
	);

	return `{"events":[${events.join(',')}],"cursor":${JSON.stringify(page.cursor)}}`;
}

export interface ActivityCursor {
	generation: bigint;
	xid: bigint;
	seq: bigint;
}

export function encodeCursor(position: ActivityCursor): string {
	return Buffer.from(`${position.generation}:${position.xid}:${position.seq}`).toString(
		'base64url'
	);
}

/**
 * `xid` is the `xmin` for rows older than `audit_event_xid`, and a two-part cursor is generation
 * zero, so cursors issued before either change still resume.
 */
export function decodeCursor(raw: string | null): ActivityCursor | null {
	if (!raw) return null;

	const decoded = Buffer.from(raw, 'base64url').toString('utf8');
	const match = /^(?:(\d+):)?(\d+):(\d+)$/.exec(decoded);
	if (!match) return null;

	const position = {
		generation: BigInt(match[1] ?? 0),
		xid: BigInt(match[2]!),
		seq: BigInt(match[3]!)
	};
	// Past bigint, Postgres raises a range error, which would be a 500.
	if (position.generation > MAX_BIGINT || position.xid > MAX_BIGINT || position.seq > MAX_BIGINT)
		return null;

	return position;
}

const MAX_BIGINT = 2n ** 63n - 1n;

export class ActivityIdsUnfit extends Error {
	constructor() {
		super('the activity ids do not fit this database server');
	}
}

export class CursorSuperseded extends Error {
	constructor() {
		super('the cursor is from before the activity ids were rebuilt or the database restored');
	}
}

export class CursorUnknown extends Error {
	constructor() {
		super('the cursor names no event');
	}
}

/** Keyed by handle, so a second database is checked for itself. */
const fitting = new WeakSet<Db>();

/** Remembered once true: the check scans both tables, and only a restore can undo it. */
export async function activityIdsFit(db: Db): Promise<boolean> {
	if (fitting.has(db)) return true;

	const rows = (await db.execute(sql.raw(ACTIVITY_IDS_FIT))) as unknown as { fit: string }[];
	if (rows[0]!.fit !== 'true') return false;

	fitting.add(db);
	return true;
}

async function currentGeneration(db: Db): Promise<bigint> {
	const rows = (await db.execute(
		sql`SELECT coalesce((SELECT generation FROM audit_event_xid_generation), 0)::text AS generation`
	)) as unknown as { generation: string }[];

	return BigInt(rows[0]!.generation);
}

/**
 * Ordered by `(xid, seq)` below the oldest running transaction: `seq` is assigned at INSERT, so a
 * lower one can commit after a higher one was served, and paging on `seq` alone would skip it.
 * `ip`, `ua` and `actor_id` must stay out of the projection.
 */
export async function readActivity(
	db: Db,
	input: { cursor: ActivityCursor | null; action?: string; limit?: number }
): Promise<ActivityPage> {
	if (!(await activityIdsFit(db))) throw new ActivityIdsUnfit();

	const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
	const [horizon, generation] = await Promise.all([currentHorizon(db), currentGeneration(db)]);
	if (input.cursor && (input.cursor.generation !== generation || input.cursor.xid >= horizon)) {
		throw new CursorSuperseded();
	}
	if (input.cursor) {
		const named = await db.execute(sql`
			SELECT 1 FROM audit_event_xid WHERE xid = ${input.cursor.xid} AND seq = ${input.cursor.seq}
		`);
		if (named.length === 0) throw new CursorUnknown();
	}
	const cursor = input.cursor ?? { xid: 0n, seq: 0n };
	// Unescaped, a `%` or `_` in the parameter would widen the prefix match.
	const actionPrefix = input.action
		? `${input.action.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
		: null;

	// Formatted in Postgres: `db.execute` returns non-ISO text, and a Date would drop the microseconds.
	const rows = (await db.execute(sql`
		SELECT e.seq::text AS seq,
		       x.xid::text AS xid,
		       to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
		       e.action,
		       e.actor_type AS "actorType",
		       e.subject_type AS "subjectType",
		       e.subject_id AS "subjectId",
		       e.request_id AS "requestId",
		       ${PUBLISHED_META} AS meta
		FROM audit_event_xid x
		JOIN audit_event e ON e.seq = x.seq
		WHERE x.xid < ${horizon}
		  AND (x.xid, x.seq) > (${cursor.xid}, ${cursor.seq})
		  AND (${actionPrefix}::text IS NULL OR e.action LIKE ${actionPrefix})
		-- Qualified: the projection aliases seq and xid as text, and a bare
		-- name here would sort by that output column ('1000' before '990')
		-- while the keyset above compares the bigint, skipping rows for good.
		-- Ascending on both, which is the primary key's own order, so the index
		-- delivers the rows sorted and LIMIT stops the walk.
		ORDER BY x.xid, x.seq
		LIMIT ${limit}
	`)) as unknown as (ActivityRow & { xid: string })[];

	const last = rows.at(-1);

	return {
		events: rows.map((row) => ({
			seq: row.seq,
			at: row.at,
			action: row.action,
			actorType: row.actorType,
			subjectType: row.subjectType,
			subjectId: row.subjectId,
			requestId: row.requestId,
			meta: row.meta
		})),
		cursor: last ? encodeCursor({ generation, xid: BigInt(last.xid), seq: BigInt(last.seq) }) : null
	};
}
