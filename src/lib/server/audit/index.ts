import { and, asc, desc, eq, gt, gte, lt, lte, sql, type SQL } from 'drizzle-orm';
import { auditEvent } from '../db/schema';
import type { Db } from '../db';
import type { ConfirmedVia } from '../db/schema';
import { activeTraceId } from '../telemetry';
import { clipText } from '../text-input';
import { applyMetaFreeze, reportUndeclaredMetaKeys } from './meta-keys';

/** The person who confirmed what an agent asked for. */
export type Confirmation = {
	confirmedVia: ConfirmedVia;
	confirmedBy: string;
	pendingActionId: string;
};

/** A `staff` id is always a `staff_user.id`, never an OIDC `sub`, which belongs in `meta`. */
export type AuditActor =
	// `clientHost` is from the client's metadata URL, never a name the client chose.
	| {
			type: 'staff';
			id: string;
			via?: { grantId: string; clientHost: string; confirmation?: Confirmation };
	  }
	| { type: 'staff-unresolved'; id: null }
	| { type: 'requester'; id: string | null }
	// The id is a `subscription.id`; the address never enters the log.
	| { type: 'subscriber'; id: string }
	| { type: 'system'; id: null }
	// `credentialId` is absent only on events that no token caused.
	| { type: 'service'; id: string; credentialId?: string }
	// The id is a `scim_secret.id`.
	| { type: 'scim'; id: string };

/** Keyed by the union, so an actor type missing here does not compile. */
const ACTOR_TYPE_KEYS: Record<AuditActor['type'], null> = {
	staff: null,
	'staff-unresolved': null,
	requester: null,
	subscriber: null,
	system: null,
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

export interface Origin {
	ip?: string;
	ua?: string;
}

export interface StaffAct extends Origin {
	staffId: string;
}

export type AuditEventRow = typeof auditEvent.$inferSelect;

/** Every row below it is final, within one xid epoch: a row's `xmin` is a bare 32-bit xid. */
export async function currentHorizon(db: Db): Promise<bigint> {
	const rows = (await db.execute(
		sql`SELECT pg_snapshot_xmin(pg_current_snapshot())::text::bigint AS horizon`
	)) as unknown as { horizon: string }[];

	return BigInt(rows[0]!.horizon);
}

/** The header is the caller's to write, at any length, and a row is never deleted. */
export const MAX_UA_LENGTH = 512;

/** The only way into the log, so the freeze on `meta` cannot be bypassed. */
export async function recordEvent(db: Db, input: AuditEventInput): Promise<void> {
	await recordEvents(db, [input]);
}

export async function recordEvents(db: Db, inputs: AuditEventInput[]): Promise<void> {
	if (inputs.length === 0) return;
	const frozen = inputs.map((input) => {
		const { meta, dropped } = applyMetaFreeze(input.action, input.meta);
		const confirmation = input.actor.type === 'staff' ? input.actor.via?.confirmation : undefined;
		return { input, dropped, meta: confirmation ? { ...meta, ...confirmation } : meta };
	});

	await db.insert(auditEvent).values(
		frozen.map(({ input, meta }) => ({
			action: input.action,
			actorType: input.actor.type,
			actorId: input.actor.id,
			subjectType: input.subjectType ?? null,
			subjectId: input.subjectId ?? null,
			ip: input.ip ?? null,
			ua: typeof input.ua === 'string' ? clipText(input.ua, MAX_UA_LENGTH) : null,
			requestId: input.requestId ?? activeTraceId() ?? null,
			meta,
			actorGrantId: input.actor.type === 'staff' ? (input.actor.via?.grantId ?? null) : null,
			actorClientHost: input.actor.type === 'staff' ? (input.actor.via?.clientHost ?? null) : null,
			actorCredentialId: input.actor.type === 'service' ? (input.actor.credentialId ?? null) : null
		}))
	);

	// After the insert, because this throws in development and the row is still worth having.
	for (const { input, dropped } of frozen) {
		if (dropped.length > 0) reportUndeclaredMetaKeys(input.action, dropped);
	}
}

export interface AuditMatch {
	action?: string;
	actorType?: AuditActor['type'];
	actorId?: string;
	subjectType?: string;
	subjectId?: string;
	from?: Date;
	to?: Date;
	/** A second lower bound, beside `from`. */
	since?: Date;
	/** What a download event names in its `meta`. */
	documentId?: string;
	tier?: string;
}

export interface AuditFilter extends AuditMatch {
	beforeSeq?: bigint;
	afterSeq?: bigint;
	limit?: number;
}

export const MAX_LIMIT = 500;

/** Shared with the export and the chart, which would otherwise show rows the page's filter hides. */
export function matchConditions(match: AuditMatch): SQL[] {
	const conditions: SQL[] = [];
	if (match.action) conditions.push(eq(auditEvent.action, match.action));
	if (match.actorType) conditions.push(eq(auditEvent.actorType, match.actorType));
	if (match.actorId) conditions.push(eq(auditEvent.actorId, match.actorId));
	if (match.subjectType) conditions.push(eq(auditEvent.subjectType, match.subjectType));
	if (match.subjectId) conditions.push(eq(auditEvent.subjectId, match.subjectId));
	if (match.from) conditions.push(gte(auditEvent.at, match.from));
	if (match.to) conditions.push(lte(auditEvent.at, match.to));
	if (match.since) conditions.push(gte(auditEvent.at, match.since));
	if (match.documentId) {
		conditions.push(sql`${auditEvent.meta}->>'documentId' = ${match.documentId}`);
	}
	if (match.tier) conditions.push(sql`${auditEvent.meta}->>'tier' = ${match.tier}`);
	return conditions;
}

function pageConditions(filter: AuditFilter): SQL[] {
	const conditions = matchConditions(filter);
	// Never OFFSET: new events would shift the pages.
	if (filter.beforeSeq !== undefined) conditions.push(lt(auditEvent.seq, filter.beforeSeq));
	if (filter.afterSeq !== undefined) conditions.push(gt(auditEvent.seq, filter.afterSeq));
	return conditions;
}

/** `seq DESC` above a cursor would return the newest events of all, hence ascending, reversed. */
function forward(filter: AuditFilter): boolean {
	return filter.afterSeq !== undefined;
}

function newestFirst<T>(filter: AuditFilter, rows: T[]): T[] {
	return forward(filter) ? rows.reverse() : rows;
}

export async function queryEvents(db: Db, filter: AuditFilter): Promise<AuditEventRow[]> {
	const conditions = pageConditions(filter);

	const rows = await db
		.select()
		.from(auditEvent)
		.where(conditions.length > 0 ? and(...conditions) : undefined)
		.orderBy(forward(filter) ? asc(auditEvent.seq) : desc(auditEvent.seq))
		.limit(Math.min(filter.limit ?? 100, MAX_LIMIT));
	return newestFirst(filter, rows);
}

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

/** Read as text, or the driver would turn `meta` numerics into doubles. */
export async function queryEventsForExport(db: Db, filter: AuditFilter): Promise<AuditExportRow[]> {
	const conditions = pageConditions(filter);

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
