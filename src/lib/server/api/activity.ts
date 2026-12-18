import { sql } from 'drizzle-orm';
import { ACTIVITY_IDS_FIT } from '../../../../tools/activity-ids.js';
import { currentHorizon, MAX_LIMIT } from '../audit';
import { WITHHELD_META_KEYS } from '../audit/meta-keys';
import type { SQL } from 'drizzle-orm';
import type { Db } from '../db';

const DEFAULT_LIMIT = 100;

/**
 * `meta`, minus the keys its action never publishes (`WITHHELD_META_KEYS`).
 *
 * **In the projection, not in the serializer** — the same construction §7.2
 * uses for `ip`, `ua` and `actor_id`: the withheld values never leave Postgres,
 * so no later change to `serializeActivityPage` or to `ActivityRow` can
 * reintroduce them.
 *
 * Removed with jsonb's `-` operator, chained one key at a time, rather than in
 * JavaScript: this column is read as *text* on purpose, because the driver
 * parses jsonb numerics into IEEE doubles (spec §4.1). Parsing it to filter a
 * key out and re-encoding it is exactly the corruption the text projection
 * exists to prevent.
 *
 * Built from the registry rather than written out, so adding a withheld key is
 * the one-line change adding a declared key is.
 */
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
	// Serialised as a string, not a number: `seq` is bigserial and outruns a JS
	// number, and a consumer parsing JSON gets a lossy value with no warning.
	seq: string;
	at: string;
	action: string;
	actorType: string;
	subjectType: string | null;
	subjectId: string | null;
	requestId: string | null;
	/**
	 * Raw jsonb text — not a parsed object. The driver parses jsonb numerics into
	 * IEEE doubles, so a value like 1234567890123456789 comes back as
	 * 1234567890123456800 and 0.1 arithmetic silently replaces arbitrary
	 * precision (spec §4.1). `serializeActivityPage` splices this in verbatim
	 * rather than round-tripping it, the way `auditsink/serialize.ts` does with
	 * the same column.
	 *
	 * The stored column minus the keys its action never publishes — the removal
	 * happens in Postgres, in `PUBLISHED_META`, for the same reason the text is
	 * never parsed here.
	 */
	meta: string | null;
}

export interface ActivityPage {
	events: ActivityRow[];
	/** Null when the page is empty — there is no new position to report. */
	cursor: string | null;
}

/**
 * The response body. Hand-built rather than `JSON.stringify(page)` because
 * `meta` is raw jsonb text: stringifying it would publish an object as a
 * quoted string, and parsing it first to avoid that is the precision loss the
 * text projection exists to prevent (spec §4.1).
 *
 * Every other value goes through `JSON.stringify`, so escaping is the
 * platform's job and not this function's. `meta` is spliced unquoted: Postgres
 * guarantees jsonb's text form is valid JSON, and jsonb's own key
 * normalization already makes it deterministic.
 *
 * `JSON.rawJSON` is not the answer here — it accepts only primitives, and the
 * deployed runtime is Node 22 regardless.
 */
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

/**
 * A position in the ledger, and the numbering it is a position in:
 * `generation` is `audit_event_xid_generation`'s value when the cursor was
 * issued, zero where no rebuild has happened.
 */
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
 * Opaque both ways (spec §7.1.1): a caller must not be able to construct one,
 * because it encodes three values today and the key must stay changeable
 * without a `/v2`. Anything that is not one of ours is null, and the route
 * turns a *present* malformed cursor into a 400 rather than silently
 * restarting.
 *
 * The second value is the row's `audit_event_xid.xid`. For a row older than
 * that table it is the `xmin` the row carried when the table was filled, which
 * is the value a cursor issued against `xmin` holds, so such a cursor resumes
 * where it left off.
 *
 * A cursor of two values is one issued before cursors carried a generation.
 * It reads as generation zero, which is the generation of a database whose ids
 * have never been rebuilt: there it names the position it always did, and
 * after a rebuild `readActivity` refuses it like any other superseded cursor.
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
	// All three are compared against `bigint` columns. A larger number is not
	// one of ours, and passed on it is a Postgres range error, which is a 500.
	if (position.generation > MAX_BIGINT || position.xid > MAX_BIGINT || position.seq > MAX_BIGINT)
		return null;

	return position;
}

const MAX_BIGINT = 2n ** 63n - 1n;

/**
 * The stored ids do not fit this database server: it was loaded from a dump or
 * moved, and tools/rebuild-activity-ids.js has not been run (self-hosting §6).
 * Thrown rather than served around, because what the reader could still
 * deliver is a log with the restored history missing from it, and a consumer
 * cannot tell that from a complete one.
 */
export class ActivityIdsUnfit extends Error {
	constructor() {
		super('the activity ids do not fit this database server');
	}
}

/**
 * The cursor names a position in a numbering this database no longer has: the
 * ids were rebuilt since it was issued, or the database was put back to a
 * moment before it was. Resuming from it would pass over events without
 * saying so; the consumer starts again without one.
 */
export class CursorSuperseded extends Error {
	constructor() {
		super('the cursor is from before the activity ids were rebuilt or the database restored');
	}
}

/**
 * The cursor is well-formed and current but names no event: every cursor this
 * server issues names the last event of a page, so this one was made up.
 */
export class CursorUnknown extends Error {
	constructor() {
		super('the cursor names no event');
	}
}

/**
 * The database handles whose ids have been found to fit. A handle and not a
 * flag, so nothing is decided at import and a second database (a test's) is
 * asked for itself.
 */
const fitting = new WeakSet<Db>();

/**
 * Whether `audit_event_xid` fits this server, by the statement the operator's
 * rebuild decides with. Remembered once true: the check reads both tables
 * whole, and ids that fit stop fitting only through a restore, which replaces
 * the database under a stopped application. Asked again on every call while
 * false, so the rebuild is noticed without a restart.
 */
export async function activityIdsFit(db: Db): Promise<boolean> {
	if (fitting.has(db)) return true;

	// Read as text: `db.execute` applies no type parsers, and the tool reads
	// the same column through a driver that does.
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
 * The window subsystems A and B already read (B §1.1), for the reason they read
 * it: `seq` is `bigserial`, assigned at INSERT and not at COMMIT, so a row with
 * a lower `seq` can become visible *after* a higher one has been handed out. A
 * consumer paging on `seq` alone skips it permanently and is never told.
 *
 * `currentHorizon` is the oldest transaction still running; everything below it
 * has completed, so ordering by `(xid, seq)` under it is stable forever.
 *
 * **Keyed on `audit_event_xid`, not on `xmin`** (backlog `ACTIVITY-SCAN`).
 * `xmin` is the same transaction id but cannot be indexed, so ordering by it
 * scans and sorts the whole ledger whatever the cursor. The keyset walks
 * `audit_event_xid`'s primary key and joins each event by `seq`, so a page
 * reads the rows it returns. Unlike `xmin`, the stored id does not move when a
 * requester purge rewrites a row, so a purged event is not delivered a second
 * time; nothing the purge changes is in the projection anyway.
 *
 * **`ip`, `ua` and `actor_id` are absent from the projection, not from a later
 * serializer** (spec §7.2). The personal columns never leave Postgres, so a
 * column added to `audit_event` tomorrow is withheld by construction rather
 * than published until somebody notices. `PUBLISHED_META` extends that one
 * level in, to the keys inside `meta` that are written but never published.
 *
 * **Two refusals come before the page**, both for a state in which a page
 * would look complete and not be. `ActivityIdsUnfit`: the ids are another
 * server's, and the restored history sits above the horizon. `CursorSuperseded`:
 * the cursor is of another generation, or it names an id at or above the
 * horizon — which no cursor issued by this server can, since a page ends below
 * the horizon it was read under and the horizon never moves back.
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
	// One primary-key probe. A MAC would also refuse a position copied from a
	// real event, but such a position is one the server could have issued.
	if (input.cursor) {
		const named = await db.execute(sql`
			SELECT 1 FROM audit_event_xid WHERE xid = ${input.cursor.xid} AND seq = ${input.cursor.seq}
		`);
		if (named.length === 0) throw new CursorUnknown();
	}
	const cursor = input.cursor ?? { xid: 0n, seq: 0n };
	// `%` and `_` are LIKE metacharacters and action names contain `_`
	// (`api_token.created`). Escaped so the filter is the prefix match §7.1
	// documents rather than a pattern the caller can widen — a `%` anywhere in
	// the parameter would turn it into a substring match and hand back rows the
	// consumer did not ask for, with nothing saying so. Backslash is LIKE's
	// default escape character, so no ESCAPE clause is needed.
	const actionPrefix = input.action
		? `${input.action.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
		: null;

	// `at` is formatted in Postgres, not by the driver, and to microseconds:
	// `db.execute` hands a timestamptz back as its Postgres text form
	// ("2026-09-05 14:51:39.598978+00"), which is not ISO-8601, and postgres-js's
	// own parser would truncate the microseconds to a millisecond Date (spec
	// §4.1). This is the projection `auditsink/serialize.ts` reads the same
	// column with, for the same reason.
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
		// `xid` is the cursor's other half and is not part of the published
		// shape (spec §7.1.1), so it is dropped here rather than in the
		// serializer: a caller cannot reconstruct a cursor from a page it was
		// handed. Named fields rather than a rest-destructure because eslint's
		// `ignoreRestSiblings` is off in this config.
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
