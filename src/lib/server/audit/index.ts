import { and, asc, desc, eq, gt, gte, lt, lte, sql, type SQL } from 'drizzle-orm';
import { auditEvent } from '../db/schema';
import type { Db } from '../db';
import { activeTraceId } from '../telemetry';
import { applyMetaFreeze, reportUndeclaredMetaKeys } from './meta-keys';

/**
 * `id` is typed per actor type so the two identifier spaces this system has
 * for a human staff member can never be confused at a call site: an
 * *identified* staff actor's `id` is always a `staff_user.id` (UUID) — never
 * a raw OIDC `sub`. A login attempt that never resolved to a staff_user row
 * (e.g. a denied login) is `staff-unresolved` with a null id; the OIDC
 * subject belongs in `meta`, not in an identifier column shared with real
 * staff_user ids.
 */
export type AuditActor =
	// `via` when the person acted through an agent (operations spec §Audit
	// attribution): the person stays the actor, and the grant and the client's
	// host say which agent. The host is the client's metadata document's, never
	// a name the client chose.
	| { type: 'staff'; id: string; via?: { grantId: string; clientHost: string } }
	| { type: 'staff-unresolved'; id: null }
	| { type: 'requester'; id: string | null }
	// A person confirming a subscription is not staff and not a requester, and
	// `system` would make "who consented" unanswerable in precisely the case
	// where consent is the fact being evidenced (spec §10.1, P4.11). The id is
	// always a `subscription.id`; the address never appears in any audit column.
	| { type: 'subscriber'; id: string }
	| { type: 'system'; id: null }
	// An inbound API token is neither `staff`, `requester` nor `system`, and
	// attributing a token-caused decision to `system` would make "who approved
	// this" unanswerable in precisely the case an auditor cares about (spec
	// §8.1). The id is a `service_principal.id`: #163 made each token an API
	// client that kept its id, and nothing writes this actor any more.
	//
	// D1 defines it and writes none: the read API publishes `actor.type` as a
	// closed set (spec §7.2), so the set is complete before the interface goes
	// public rather than gaining a value in D2 that consumers have not seen.
	// `audit_event_actor_type_check` was widened in drizzle/0029 to match —
	// `recordEvent` writes this verbatim, so a variant the constraint does not
	// permit is a runtime rejection inside the audit write, not a type error.
	| { type: 'api-token'; id: string }
	// A service principal (S1b): an integration an operator registered, acting
	// through `/api/v2` with no person behind it. `id` is always a
	// `service_principal.id`. `credentialId` names the credential the token was
	// issued from and is written to `actor_credential_id`, as a staff actor's
	// `via` is to `actor_grant_id`; it is absent only on an event about a
	// principal that no token caused (a staff member registering one).
	| { type: 'service'; id: string; credentialId?: string }
	// The identity provider's SCIM client. The id is always a `scim_secret.id`;
	// before SCIM had a secret of its own it was recorded as an `api-token`.
	| { type: 'scim'; id: string };

/**
 * Every actor type, in the order the union declares them — for the admin
 * filter, which must be able to name each one or it silently hides those rows.
 *
 * Keyed by `AuditActor['type']` rather than written as a bare `as const` array:
 * a variant added to the union without a key here does not compile. The list
 * had already drifted once, during D1, precisely because a second copy of
 * it was bound to nothing.
 */
const ACTOR_TYPE_KEYS: Record<AuditActor['type'], null> = {
	staff: null,
	'staff-unresolved': null,
	requester: null,
	subscriber: null,
	system: null,
	'api-token': null,
	service: null,
	scim: null
};

export const ACTOR_TYPES = Object.keys(ACTOR_TYPE_KEYS) as readonly AuditActor['type'][];

export interface AuditEventInput {
	action: string;
	actor: AuditActor;
	subjectType?: string;
	subjectId?: string;
	ip?: string;
	ua?: string;
	requestId?: string;
	meta?: Record<string, unknown>;
}

/**
 * Where an act came from, for a write that records its own event: the client
 * address and user agent of the request that caused it, when there was one.
 */
export interface Origin {
	ip?: string;
	ua?: string;
}

/** A staff member acting through the console, from where. */
export interface StaffAct extends Origin {
	staffId: string;
}

export type AuditEventRow = typeof auditEvent.$inferSelect;

// Lives here rather than in egress/ because subsystems A and B both consume
// the audit log and both need the same answer to "which rows are final".
// A second copy would be two implementations of one invariant (audit sink
// spec §1.1).
/**
 * The oldest transaction id still running. Everything inserted by a
 * transaction below it has completed.
 *
 * `pg_snapshot_xmin` is epoch-extended `xid8`, but the row side of the
 * comparison in fanOut is a bare 32-bit `xid` widened by `::text::bigint`:
 * Postgres exposes no way to recover a tuple's epoch. The comparison is
 * therefore valid within one xid epoch and not across a rollover, and past one
 * it does not degrade, it breaks two ways — `xmin < horizon` becomes
 * universally true, so the visibility predicate stops excluding anything; and
 * an endpoint seeded with a horizon above 2^32 holds a cursor no raw `xmin`
 * can ever exceed, so it delivers nothing at all rather than a stranded row.
 * Centuries away at this system's write rate, and recorded as a residual
 * rather than engineered around (spec §16).
 */
export async function currentHorizon(db: Db): Promise<bigint> {
	const rows = (await db.execute(
		sql`SELECT pg_snapshot_xmin(pg_current_snapshot())::text::bigint AS horizon`
	)) as unknown as { horizon: string }[];

	return BigInt(rows[0]!.horizon);
}

/**
 * Appends an event to the audit log. There is deliberately no update or
 * delete counterpart: the log is append-only.
 *
 * `meta` passes through the freeze in `./meta-keys.ts` on the way in, which is
 * why the freeze cannot be bypassed by a call site: `meta` is a published,
 * unerasable shape (inbound API spec §12.4) and this, with `recordEvents`, is
 * the one path that writes it.
 */
export async function recordEvent(db: Db, input: AuditEventInput): Promise<void> {
	await recordEvents(db, [input]);
}

/**
 * `recordEvent` for many events in one statement, appended in the order given:
 * an import that creates two thousand answers writes two thousand events
 * without two thousand round trips.
 */
export async function recordEvents(db: Db, inputs: AuditEventInput[]): Promise<void> {
	if (inputs.length === 0) return;
	const frozen = inputs.map((input) => ({ input, ...applyMetaFreeze(input.action, input.meta) }));

	await db.insert(auditEvent).values(
		frozen.map(({ input, meta }) => ({
			action: input.action,
			actorType: input.actor.type,
			actorId: input.actor.id,
			subjectType: input.subjectType ?? null,
			subjectId: input.subjectId ?? null,
			ip: input.ip ?? null,
			ua: input.ua ?? null,
			// The correlation column has existed since Phase 0 with no writer. The
			// trace id gives it one, so "who downloaded this" and "why was that
			// request slow" become the same query. An explicit value still wins, and
			// with tracing off this stays null rather than becoming a constant.
			requestId: input.requestId ?? activeTraceId() ?? null,
			meta,
			actorGrantId: input.actor.type === 'staff' ? (input.actor.via?.grantId ?? null) : null,
			actorClientHost: input.actor.type === 'staff' ? (input.actor.via?.clientHost ?? null) : null,
			actorCredentialId: input.actor.type === 'service' ? (input.actor.credentialId ?? null) : null
		}))
	);

	// After the insert, not before: in development this throws, and the row a
	// production container would have written — minus the undeclared key, plus
	// `metaKeysDropped` naming it — is the row worth having while you fix the
	// declaration.
	for (const { input, dropped } of frozen) {
		if (dropped.length > 0) reportUndeclaredMetaKeys(input.action, dropped);
	}
}

export interface AuditFilter {
	action?: string;
	actorType?: AuditActor['type'];
	actorId?: string;
	subjectType?: string;
	subjectId?: string;
	from?: Date;
	to?: Date;
	/** Keyset cursor: return events with `seq` strictly below this. */
	beforeSeq?: bigint;
	/**
	 * Keyset cursor the other way: return the `limit` events with `seq`
	 * strictly above this that sit nearest to it, still newest first.
	 */
	afterSeq?: bigint;
	limit?: number;
}

/**
 * Above this a page stops being a table and starts being an export. Exported
 * because the inbound API reads the same table and must not have a second cap:
 * one table, one answer to "how much can a caller ask for at once".
 */
export const MAX_LIMIT = 500;

/**
 * What an `AuditFilter` means, in one place. The page and the CSV export read
 * the same table through the same filter object, and the export used to spell
 * the predicate out a second time in raw SQL — where it honoured five of these
 * nine fields and silently dropped the rest. A filter the page narrows by and
 * the export ignores hands an operator a wider slice of a table carrying every
 * actor's IP than the screen they exported from.
 */
function auditConditions(filter: AuditFilter): SQL[] {
	const conditions: SQL[] = [];
	if (filter.action) conditions.push(eq(auditEvent.action, filter.action));
	if (filter.actorType) conditions.push(eq(auditEvent.actorType, filter.actorType));
	if (filter.actorId) conditions.push(eq(auditEvent.actorId, filter.actorId));
	if (filter.subjectType) conditions.push(eq(auditEvent.subjectType, filter.subjectType));
	if (filter.subjectId) conditions.push(eq(auditEvent.subjectId, filter.subjectId));
	if (filter.from) conditions.push(gte(auditEvent.at, filter.from));
	if (filter.to) conditions.push(lte(auditEvent.at, filter.to));
	// Keyset rather than OFFSET: the log only grows, and OFFSET over a growing
	// table both slows down and skips rows as new events arrive mid-paging.
	if (filter.beforeSeq !== undefined) conditions.push(lt(auditEvent.seq, filter.beforeSeq));
	if (filter.afterSeq !== undefined) conditions.push(gt(auditEvent.seq, filter.afterSeq));
	return conditions;
}

/**
 * Paging forward has to walk up from the cursor: `seq DESC LIMIT n` above it
 * would return the newest n events in the whole log, skipping every page in
 * between. So an `afterSeq` read is ordered ascending and reversed before it is
 * returned, and both directions hand back newest first.
 */
function forward(filter: AuditFilter): boolean {
	return filter.afterSeq !== undefined;
}

function newestFirst<T>(filter: AuditFilter, rows: T[]): T[] {
	return forward(filter) ? rows.reverse() : rows;
}

export async function queryEvents(db: Db, filter: AuditFilter): Promise<AuditEventRow[]> {
	const conditions = auditConditions(filter);

	const rows = await db
		.select()
		.from(auditEvent)
		.where(conditions.length > 0 ? and(...conditions) : undefined)
		.orderBy(forward(filter) ? asc(auditEvent.seq) : desc(auditEvent.seq))
		.limit(Math.min(filter.limit ?? 100, MAX_LIMIT));
	return newestFirst(filter, rows);
}

/** The CSV export's row shape — every column the export publishes, and
 * nothing else (no `id`, no `request_id`: not part of the export's contract). */
export interface AuditExportRow {
	seq: string;
	at: string;
	actorType: string;
	actorId: string | null;
	action: string;
	subjectType: string | null;
	subjectId: string | null;
	ip: string | null;
	ua: string | null;
	meta: string | null;
}

/**
 * The CSV export's projection: the same rows `queryEvents` would return, with
 * every value read as text.
 *
 * The casts are the trap `auditsink/serialize.ts`'s AUDIT_SELECT and
 * `api/activity.ts`'s readActivity both exist for — `seq` is a bigserial and
 * `at` a timestamptz, and `meta` is jsonb whose arbitrary-precision numerics a
 * JSON.parse/stringify round trip would silently narrow to a double. Casting in
 * SQL means the driver hands back exactly the characters that reach the file.
 *
 * The predicate is `auditConditions`, shared with the page, so no field of
 * `AuditFilter` can be honoured by one surface and ignored by the other. The
 * one deliberate difference is the cap: MAX_LIMIT rather than `filter.limit`,
 * because `audit_event` only grows and this table already has one answer to
 * "how much can be asked for at once" — an export is not a second answer. An
 * unfiltered export is therefore the newest MAX_LIMIT rows, in the page's own
 * order, rather than a scan of the whole ledger. Exported from a page
 * reached through Newer, it is the MAX_LIMIT rows nearest that page's cursor,
 * so the rows on screen are in the file, as they are for `beforeSeq`.
 */
export async function queryEventsForExport(db: Db, filter: AuditFilter): Promise<AuditExportRow[]> {
	const conditions = auditConditions(filter);

	const rows = await db
		.select({
			seq: sql<string>`${auditEvent.seq}::text`,
			at: sql<string>`to_char(${auditEvent.at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
			actorType: auditEvent.actorType,
			actorId: auditEvent.actorId,
			action: auditEvent.action,
			subjectType: auditEvent.subjectType,
			subjectId: auditEvent.subjectId,
			ip: auditEvent.ip,
			ua: auditEvent.ua,
			meta: sql<string | null>`${auditEvent.meta}::text`
		})
		.from(auditEvent)
		.where(conditions.length > 0 ? and(...conditions) : undefined)
		.orderBy(forward(filter) ? asc(auditEvent.seq) : desc(auditEvent.seq))
		.limit(MAX_LIMIT);
	return newestFirst(filter, rows);
}
