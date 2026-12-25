import { sql } from 'drizzle-orm';
import { MAX_LIMIT } from '../audit';
import { WITHHELD_META_KEYS } from '../audit/meta-keys';
import { assertActivityIdsFit, openStream, selectEvents, STREAM_START } from '../audit/stream';
import type { SQL } from 'drizzle-orm';
import type { Db } from '../db';
import type { StreamPosition } from '../audit/stream';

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

export interface ActivityCursor extends StreamPosition {
	generation: bigint;
}

export function encodeCursor(position: ActivityCursor): string {
	return Buffer.from(`${position.generation}:${position.xid}:${position.seq}`).toString(
		'base64url'
	);
}

export function decodeCursor(raw: string | null): ActivityCursor | null {
	if (!raw) return null;

	const decoded = Buffer.from(raw, 'base64url').toString('utf8');
	const match = /^(\d+):(\d+):(\d+)$/.exec(decoded);
	if (!match) return null;

	const position = {
		generation: BigInt(match[1]!),
		xid: BigInt(match[2]!),
		seq: BigInt(match[3]!)
	};
	// Past bigint, Postgres raises a range error, which would be a 500.
	if (position.generation > MAX_BIGINT || position.xid > MAX_BIGINT || position.seq > MAX_BIGINT)
		return null;

	return position;
}

const MAX_BIGINT = 2n ** 63n - 1n;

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

async function currentGeneration(db: Db): Promise<bigint> {
	const rows = (await db.execute(
		sql`SELECT coalesce((SELECT generation FROM audit_event_xid_generation), 0)::text AS generation`
	)) as unknown as { generation: string }[];

	return BigInt(rows[0]!.generation);
}

/** `ip`, `ua` and `actor_id` must stay out of the projection. */
export async function readActivity(
	db: Db,
	input: { cursor: ActivityCursor | null; action?: string; limit?: number }
): Promise<ActivityPage> {
	const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
	await assertActivityIdsFit(db);
	const [horizon, generation] = await Promise.all([openStream(db), currentGeneration(db)]);
	if (input.cursor && (input.cursor.generation !== generation || input.cursor.xid >= horizon)) {
		throw new CursorSuperseded();
	}
	if (input.cursor) {
		const named = await db.execute(sql`
			SELECT 1 FROM audit_event_xid
			WHERE xid = ${input.cursor.xid} AND seq = ${input.cursor.seq} AND NOT erasure
		`);
		if (named.length === 0) throw new CursorUnknown();
	}
	// Unescaped, a `%` or `_` in the parameter would widen the prefix match.
	const actionPrefix = input.action
		? `${input.action.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
		: null;

	// Formatted in Postgres: `db.execute` returns non-ISO text, and a Date would drop the microseconds.
	const columns = sql`
		e.seq::text AS seq,
		x.xid::text AS xid,
		to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
		e.action,
		e.actor_type AS "actorType",
		e.subject_type AS "subjectType",
		e.subject_id AS "subjectId",
		e.request_id AS "requestId",
		${PUBLISHED_META} AS meta`;
	const rows = (await db.execute(
		selectEvents(columns, {
			after: input.cursor ?? STREAM_START,
			upTo: { horizon },
			erasures: false,
			where: actionPrefix === null ? undefined : sql`e.action LIKE ${actionPrefix}`,
			limit
		})
	)) as unknown as (ActivityRow & { xid: string })[];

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
