import { and, eq, inArray, sql } from 'drizzle-orm';
import { OPERATOR_DISABLE_REASON } from '../../egress-reasons';
import { recordEvent } from '../audit';
import { activityIdsFit, streamHead } from '../audit/stream';
import { localizePath } from '../../i18n/locale';
import { getConfig } from '../config';
import {
	EGRESS_FORMATS,
	eventDelivery,
	eventEndpoint,
	eventEndpointFilter,
	type DeliveryErrorReason,
	type EgressFormat
} from '../db/schema';
import { postEvent } from './client';
import {
	EgressDestinationRejected,
	validateEndpointUrl,
	type AllowEntry,
	type LookupAll
} from './destination';
import { pendingDepthByEndpoint } from './deliver';
import { isValidPattern, matchesPattern, patternsByEndpoint } from './filter';
import { formatEvent, requiresSigning } from './format';
import { endpointSecret, eventHeaders } from './secret';
import type { Db } from '../db';
import type { EventModel } from './model';

export type DeliveryStatus = 'pending' | 'delivered' | 'failed' | 'skipped';

export interface EndpointSummary {
	id: string;
	name: string;
	format: EgressFormat;
	/** The host only: a Teams URL carries its secret in the query string. */
	host: string;
	enabled: boolean;
	disabledReason: string | null;
	lastSuccessAt: Date | null;
	lastOutcome: { status: DeliveryStatus; statusCode: number | null } | null;
	pendingDepth: number;
	patterns: string[];
}

export interface EndpointDetail extends EndpointSummary {
	url: string;
	secretVersion: number;
}

export interface EndpointInput {
	name: string;
	url: string;
	format: string;
	patterns: string[];
}

/** Omitted means "read the environment"; `signingKey: undefined` means "no key". */
export interface EndpointOptions {
	signingKey: string | undefined;
	allow?: readonly AllowEntry[];
	enabled?: boolean;
}

export interface EndpointActor {
	staffUserId: string;
	ip: string | null;
}

export class EndpointInvalid extends Error {
	constructor(
		message: string,
		readonly field: 'name' | 'url' | 'format' | 'patterns' | 'restored' | 'id'
	) {
		super(message);
		this.name = 'EndpointInvalid';
	}
}

function resolved(options: EndpointOptions | undefined): {
	signingKey: string | undefined;
	allow: readonly AllowEntry[];
	enabled: boolean;
} {
	if (options) {
		return {
			signingKey: options.signingKey,
			allow: options.allow ?? [],
			enabled: options.enabled ?? true
		};
	}
	const config = getConfig();
	return {
		signingKey: config.egress.signingKey,
		allow: config.egress.allow,
		enabled: config.egress.enabled
	};
}

function validate(
	input: EndpointInput,
	allow: readonly AllowEntry[],
	signingKey: string | undefined
): { name: string; format: EgressFormat; patterns: string[] } {
	const name = input.name.trim();
	if (name === '') throw new EndpointInvalid('a name is required', 'name');

	if (!(EGRESS_FORMATS as readonly string[]).includes(input.format)) {
		throw new EndpointInvalid(`${input.format} is not a supported format`, 'format');
	}
	const format = input.format as EgressFormat;

	try {
		validateEndpointUrl(input.url, allow);
	} catch (cause) {
		if (cause instanceof EgressDestinationRejected) {
			throw new EndpointInvalid(cause.message, 'url');
		}
		throw cause;
	}

	const patterns = [...new Set(input.patterns.map((pattern) => pattern.trim()).filter(Boolean))];
	if (patterns.length === 0) {
		throw new EndpointInvalid('at least one pattern is required', 'patterns');
	}
	for (const pattern of patterns) {
		if (!isValidPattern(pattern)) {
			throw new EndpointInvalid(`${pattern} is not a valid pattern`, 'patterns');
		}
	}

	if (requiresSigning(format) && signingKey === undefined) {
		throw new EndpointInvalid(
			`EVENT_SIGNING_KEY must be configured before a ${format} endpoint can be saved`,
			'format'
		);
	}

	return { name, format, patterns };
}

async function recordEndpointEvent(
	tx: Db,
	actor: EndpointActor,
	id: string,
	action: 'event_endpoint.created' | 'event_endpoint.updated' | 'event_endpoint.deleted',
	meta: Record<string, unknown>
): Promise<void> {
	await recordEvent(tx, {
		action,
		actor: { type: 'staff', id: actor.staffUserId },
		subjectType: 'event_endpoint',
		subjectId: id,
		ip: actor.ip ?? undefined,
		meta
	});
}

function hostOf(url: string): string {
	try {
		return new URL(url).hostname;
	} catch {
		return url;
	}
}

interface EndpointRow {
	id: string;
	name: string;
	url: string;
	format: EgressFormat;
	secretVersion: number;
	enabled: boolean;
	disabledReason: string | null;
	lastSuccessAt: Date | null;
}

async function detail(db: Db, rows: EndpointRow[]): Promise<EndpointDetail[]> {
	if (rows.length === 0) return [];
	const ids = rows.map((row) => row.id);

	const [patterns, depths, outcomes] = await Promise.all([
		patternsByEndpoint(db, ids),
		pendingDepthByEndpoint(db, ids),
		db.execute(sql`
			SELECT DISTINCT ON (endpoint_id) endpoint_id, status, last_status_code
			FROM event_delivery
			WHERE ${inArray(eventDelivery.endpointId, ids)}
			ORDER BY endpoint_id, created_at DESC, id DESC
		`) as unknown as Promise<{ endpoint_id: string; status: string; last_status_code: number | null }[]>
	]);
	const outcomeByEndpoint = new Map(
		outcomes.map((row) => [
			row.endpoint_id,
			{ status: row.status as DeliveryStatus, statusCode: row.last_status_code }
		])
	);

	return rows.map((row) => ({
		id: row.id,
		name: row.name,
		url: row.url,
		format: row.format,
		host: hostOf(row.url),
		secretVersion: row.secretVersion,
		enabled: row.enabled,
		disabledReason: row.disabledReason,
		lastSuccessAt: row.lastSuccessAt,
		lastOutcome: outcomeByEndpoint.get(row.id) ?? null,
		pendingDepth: depths.get(row.id) ?? 0,
		patterns: patterns.get(row.id) ?? []
	}));
}

const COLUMNS = {
	id: eventEndpoint.id,
	name: eventEndpoint.name,
	url: eventEndpoint.url,
	format: sql<EgressFormat>`${eventEndpoint.format}`,
	secretVersion: eventEndpoint.secretVersion,
	enabled: eventEndpoint.enabled,
	disabledReason: eventEndpoint.disabledReason,
	lastSuccessAt: eventEndpoint.lastSuccessAt
};

/** An allow-list, not a rest-spread, so a field added later cannot reach the list page. */
function summarise(endpoint: EndpointDetail): EndpointSummary {
	return {
		id: endpoint.id,
		name: endpoint.name,
		format: endpoint.format,
		host: endpoint.host,
		enabled: endpoint.enabled,
		disabledReason: endpoint.disabledReason,
		lastSuccessAt: endpoint.lastSuccessAt,
		lastOutcome: endpoint.lastOutcome,
		pendingDepth: endpoint.pendingDepth,
		patterns: endpoint.patterns
	};
}

export async function listEndpoints(db: Db): Promise<EndpointSummary[]> {
	const rows = await db.select(COLUMNS).from(eventEndpoint).orderBy(eventEndpoint.name);
	return (await detail(db, rows)).map(summarise);
}

export async function getEndpoint(db: Db, id: string): Promise<EndpointDetail | undefined> {
	const rows = await db.select(COLUMNS).from(eventEndpoint).where(eq(eventEndpoint.id, id));
	return (await detail(db, rows))[0];
}

async function requirePlaceInLog(db: Db): Promise<void> {
	if (!(await activityIdsFit(db))) {
		throw new EndpointInvalid('the activity ids do not fit this database server', 'restored');
	}
}

export async function createEndpoint(
	db: Db,
	input: EndpointInput,
	actor: EndpointActor,
	options?: EndpointOptions
): Promise<string> {
	const { signingKey, allow } = resolved(options);
	const { name, format, patterns } = validate(input, allow, signingKey);
	await requirePlaceInLog(db);

	return db.transaction(async (tx) => {
		// Not zero: a new endpoint must not replay the whole history.
		const head = await streamHead(tx);
		const [row] = await tx
			.insert(eventEndpoint)
			.values({
				name,
				url: input.url,
				format,
				cursorXid: head.xid,
				cursorSeq: head.seq
			})
			.returning({ id: eventEndpoint.id });
		const id = row!.id;

		await tx
			.insert(eventEndpointFilter)
			.values(patterns.map((pattern) => ({ endpointId: id, pattern })));

		await recordEndpointEvent(tx, actor, id, 'event_endpoint.created', { name, format, patterns });

		return id;
	});
}

export async function updateEndpoint(
	db: Db,
	id: string,
	input: EndpointInput,
	actor: EndpointActor,
	options?: EndpointOptions
): Promise<void> {
	const { signingKey, allow } = resolved(options);
	const { name, format, patterns } = validate(input, allow, signingKey);

	await db.transaction(async (tx) => {
		const updated = await tx
			.update(eventEndpoint)
			.set({ name, url: input.url, format })
			.where(eq(eventEndpoint.id, id))
			.returning({ id: eventEndpoint.id });
		if (updated.length === 0) throw new EndpointInvalid('no such endpoint', 'id');

		await tx.delete(eventEndpointFilter).where(eq(eventEndpointFilter.endpointId, id));
		await tx
			.insert(eventEndpointFilter)
			.values(patterns.map((pattern) => ({ endpointId: id, pattern })));

		await recordEndpointEvent(tx, actor, id, 'event_endpoint.updated', { name, format, patterns });
	});
}

export async function deleteEndpoint(db: Db, id: string, actor: EndpointActor): Promise<void> {
	await db.transaction(async (tx) => {
		const [deleted] = await tx
			.delete(eventEndpoint)
			.where(eq(eventEndpoint.id, id))
			.returning({ name: eventEndpoint.name, format: eventEndpoint.format });
		if (!deleted) throw new EndpointInvalid('no such endpoint', 'id');

		await recordEndpointEvent(tx, actor, id, 'event_endpoint.deleted', {
			name: deleted.name,
			format: deleted.format
		});
	});
}

export async function setEndpointEnabled(
	db: Db,
	id: string,
	input: { enabled: boolean; skipBacklog?: boolean; reason?: string },
	actor: EndpointActor
): Promise<void> {
	if (input.enabled && input.skipBacklog) await requirePlaceInLog(db);

	await db.transaction(async (tx) => {
		const reason = input.enabled ? null : input.reason?.trim() || OPERATOR_DISABLE_REASON;
		const values: Record<string, unknown> = {
			enabled: input.enabled,
			disabledAt: input.enabled ? null : new Date(),
			disabledReason: reason
		};

		if (input.enabled && input.skipBacklog) {
			const head = await streamHead(tx);
			values.cursorXid = head.xid;
			values.cursorSeq = head.seq;
		}

		const updated = await tx
			.update(eventEndpoint)
			.set(values)
			.where(eq(eventEndpoint.id, id))
			.returning({ id: eventEndpoint.id });
		if (updated.length === 0) throw new EndpointInvalid('no such endpoint', 'id');

		if (input.enabled && input.skipBacklog) {
			await tx
				.update(eventDelivery)
				.set({ status: 'skipped', lastStatusCode: null, lastError: null })
				.where(and(eq(eventDelivery.endpointId, id), eq(eventDelivery.status, 'pending')));
		}

		await recordEndpointEvent(tx, actor, id, 'event_endpoint.updated', {
			enabled: input.enabled,
			reason,
			skippedBacklog: input.skipBacklog === true
		});
	});
}

export async function bumpSecretVersion(db: Db, id: string, actor: EndpointActor): Promise<number> {
	return db.transaction(async (tx) => {
		// Incremented in SQL: two concurrent rotations must not land on one version.
		const [row] = await tx
			.update(eventEndpoint)
			.set({ secretVersion: sql`${eventEndpoint.secretVersion} + 1` })
			.where(eq(eventEndpoint.id, id))
			.returning({ secretVersion: eventEndpoint.secretVersion });
		if (!row) throw new EndpointInvalid('no such endpoint', 'id');

		await recordEndpointEvent(tx, actor, id, 'event_endpoint.updated', {
			secretVersion: row.secretVersion
		});

		return row.secretVersion;
	});
}

export const HIGH_FREQUENCY_WEEKLY_EVENTS = 200;

export function highFrequencyPatterns(
	patterns: readonly string[],
	rates: Record<string, number>
): { pattern: string; weekly: number }[] {
	return patterns
		.map((pattern) => ({
			pattern,
			weekly: Object.entries(rates)
				.filter(([action]) => matchesPattern(pattern, action))
				.reduce((total, [, count]) => total + count, 0)
		}))
		.filter((entry) => entry.weekly > HIGH_FREQUENCY_WEEKLY_EVENTS);
}

export async function actionRates(db: Db): Promise<Record<string, number>> {
	const rows = (await db.execute(sql`
		SELECT action, count(*)::int AS n
		FROM audit_event
		WHERE at > now() - interval '7 days'
		GROUP BY action
	`)) as unknown as { action: string; n: number }[];

	return Object.fromEntries(rows.map((row) => [row.action, row.n]));
}

export interface TestEventOptions extends EndpointOptions {
	lookup?: LookupAll;
}

export async function revealEndpointSecret(
	db: Db,
	id: string,
	options?: EndpointOptions
): Promise<{ secret: string } | { reason: 'signing_key_missing' }> {
	const { signingKey } = resolved(options);
	if (signingKey === undefined) return { reason: 'signing_key_missing' };

	const [endpoint] = await db
		.select({ secretVersion: eventEndpoint.secretVersion })
		.from(eventEndpoint)
		.where(eq(eventEndpoint.id, id));
	if (!endpoint) throw new EndpointInvalid('no such endpoint', 'id');

	return { secret: endpointSecret(signingKey, id, endpoint.secretVersion).toString('hex') };
}

/** `egress.test` is never written to the audit log, so no filter can match it. */
export async function sendTestEvent(
	db: Db,
	id: string,
	options?: TestEventOptions
): Promise<{ statusCode: number | null; reason: DeliveryErrorReason | null }> {
	const [endpoint] = await db
		.select({
			url: eventEndpoint.url,
			format: sql<EgressFormat>`${eventEndpoint.format}`,
			secretVersion: eventEndpoint.secretVersion
		})
		.from(eventEndpoint)
		.where(eq(eventEndpoint.id, id));
	if (!endpoint) throw new EndpointInvalid('no such endpoint', 'id');

	const { signingKey, allow, enabled } = resolved(options);
	const { baseUrl, defaultLocale: locale } = getConfig();

	if (requiresSigning(endpoint.format) && signingKey === undefined) {
		return { statusCode: null, reason: 'signing_key_missing' };
	}

	const model: EventModel = {
		action: 'egress.test',
		at: new Date(),
		eventId: crypto.randomUUID(),
		seq: '0',
		deliveryId: crypto.randomUUID(),
		subject: null,
		actor: { type: 'staff', id: null },
		verified: false,
		data: {},
		summary: 'Test event from the trust center. Nothing happened.',
		link: `${baseUrl}${localizePath(`/admin/settings/integrations/${id}`, locale)}`
	};

	const { body, contentType } = formatEvent(endpoint.format, model);

	// Includes the rotation overlap, so a test send can prove a rotation worked.
	const headers = eventHeaders({
		action: model.action,
		deliveryId: model.deliveryId,
		endpointId: id,
		secretVersion: endpoint.secretVersion,
		signingKey,
		body
	});

	const outcome = await postEvent({
		url: endpoint.url,
		enabled,
		allow,
		body,
		contentType,
		headers,
		lookup: options?.lookup
	});

	return outcome.kind === 'delivered'
		? { statusCode: outcome.statusCode, reason: null }
		: { statusCode: outcome.statusCode, reason: outcome.reason };
}
