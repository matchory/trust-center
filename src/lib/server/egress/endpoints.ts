import { and, eq, gte, inArray, ne, or, sql } from 'drizzle-orm';
import { OPERATOR_DISABLE_REASON } from '../../egress-reasons';
import { recordEvent } from '../audit';
import { activityIdsFit, streamHead } from '../audit/stream';
import { localizePath } from '../../i18n/locale';
import { getConfig } from '../config';
import { isTopic, type NotificationTopic } from '../../notification-topics';
import {
	CHANNEL_KINDS,
	eventDelivery,
	eventEndpoint,
	eventEndpointFilter,
	type ChannelKind,
	type DeliveryErrorReason,
	type EndpointKind
} from '../db/schema';
import { parseChannelAddress } from './channels/address';
import { EgressDestinationRejected, validateEndpointUrl } from './destination';
import { pendingDepthByEndpoint } from './deliver';
import { endpointAction, endpointSubject, FAMILIES, type EndpointFamily } from './family';
import { filtersByEndpoint, isValidPattern, matchesPattern, topicFilter, topicOf } from './filter';
import { displaySecret, endpointSecret } from './secret';
import { acceptsClicks, destinationOf, sendEvent, type SendOptions } from './send';
import type { Db } from '../db';

export type DeliveryStatus = 'pending' | 'delivered' | 'failed' | 'skipped';

export interface EndpointState {
	id: string;
	name: string;
	enabled: boolean;
	disabledReason: string | null;
	lastOutcome: {
		status: DeliveryStatus;
		statusCode: number | null;
		reason: DeliveryErrorReason | null;
	} | null;
	pendingDepth: number;
}

export interface EndpointSummary extends EndpointState {
	/** The host only: a receiver's URL can carry a secret. */
	host: string;
	patterns: string[];
}

export interface EndpointDetail extends EndpointSummary {
	url: string;
	secretVersion: number;
}

export interface ChannelDetail extends EndpointState {
	kind: ChannelKind;
	channelId: string;
	topics: NotificationTopic[];
	decisions: boolean;
}

export interface EndpointInput {
	name: string;
	url: string;
	patterns: string[];
}

export interface ChannelInput {
	name: string;
	/** The channel's link, or its bare id. */
	channel: string;
	topics: string[];
	/** Whether people may approve and deny from its messages. */
	decisions: boolean;
}

/** Omitted means "read the environment"; `signingKey: undefined` means "no key". */
export type EndpointOptions = Pick<SendOptions, 'signingKey'> & Partial<SendOptions>;

export interface EndpointActor {
	staffUserId: string;
	ip: string | null;
}

export class EndpointInvalid extends Error {
	constructor(
		message: string,
		readonly field:
			| 'name'
			| 'url'
			| 'signing_key'
			| 'channel'
			| 'credentials'
			| 'patterns'
			| 'topics'
			| 'decisions'
			| 'restored'
			| 'id'
	) {
		super(message);
		this.name = 'EndpointInvalid';
	}
}

function resolved(options: EndpointOptions | undefined): SendOptions {
	return options ? { allow: [], enabled: true, channels: {}, ...options } : getConfig().egress;
}

export function decidingChannels(): ChannelKind[] {
	const { channels } = getConfig().egress;
	return CHANNEL_KINDS.filter((kind) => acceptsClicks(channels, kind));
}

export function connectedChannels(): ChannelKind[] {
	const { channels } = getConfig().egress;
	return CHANNEL_KINDS.filter((kind) => channels[kind]);
}

function validName(raw: string): string {
	const name = raw.trim();
	if (name === '') throw new EndpointInvalid('a name is required', 'name');
	return name;
}

function validPatterns(raw: readonly string[]): string[] {
	const patterns = [...new Set(raw.map((pattern) => pattern.trim()).filter(Boolean))];
	if (patterns.length === 0) {
		throw new EndpointInvalid('at least one pattern is required', 'patterns');
	}
	for (const pattern of patterns) {
		if (!isValidPattern(pattern)) {
			throw new EndpointInvalid(`${pattern} is not a valid pattern`, 'patterns');
		}
	}
	return patterns;
}

interface ValidEndpoint {
	name: string;
	patterns: string[];
	kind: EndpointKind;
	url: string | null;
	channelId: string | null;
	decisions: boolean;
}

function validWebhook(input: EndpointInput, options: EndpointOptions | undefined): ValidEndpoint {
	const { allow, signingKey } = resolved(options);
	const common = { name: validName(input.name), patterns: validPatterns(input.patterns) };

	try {
		validateEndpointUrl(input.url, allow);
	} catch (cause) {
		if (cause instanceof EgressDestinationRejected) {
			throw new EndpointInvalid(cause.message, 'url');
		}
		throw cause;
	}
	if (signingKey === undefined) {
		throw new EndpointInvalid(
			'EVENT_SIGNING_KEY must be configured before a webhook can be saved',
			'signing_key'
		);
	}
	return { ...common, kind: 'webhook', url: input.url, channelId: null, decisions: false };
}

function validChannel(input: ChannelInput, options: EndpointOptions | undefined): ValidEndpoint {
	const name = validName(input.name);

	const topics = [...new Set(input.topics)].filter(isTopic);
	if (topics.length === 0) throw new EndpointInvalid('at least one topic is required', 'topics');

	const address = parseChannelAddress(input.channel);
	if (!address) throw new EndpointInvalid('not the link of a channel', 'channel');
	if (!resolved(options).channels[address.kind]) {
		throw new EndpointInvalid(`no credentials are configured for ${address.kind}`, 'credentials');
	}
	if (input.decisions && !acceptsClicks(resolved(options).channels, address.kind)) {
		throw new EndpointInvalid(`${address.kind} cannot report clicks`, 'decisions');
	}
	return {
		name,
		patterns: topics.map(topicFilter),
		...address,
		url: null,
		decisions: input.decisions
	};
}

async function recordEndpointEvent(
	tx: Db,
	actor: EndpointActor,
	{ id, kind }: { id: string; kind: EndpointKind },
	verb: 'created' | 'updated' | 'deleted',
	meta: Record<string, unknown>
): Promise<void> {
	await recordEvent(tx, {
		action: endpointAction(kind, verb),
		subjectType: endpointSubject(kind),
		actor: { type: 'staff', id: actor.staffUserId },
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

type EndpointRow = typeof eventEndpoint.$inferSelect;

async function withStates<T>(
	db: Db,
	rows: readonly EndpointRow[],
	view: (row: EndpointRow, state: EndpointState, filters: string[]) => T
): Promise<T[]> {
	if (rows.length === 0) return [];
	const ids = rows.map((row) => row.id);

	const [filters, depths, outcomes] = await Promise.all([
		filtersByEndpoint(db, ids),
		pendingDepthByEndpoint(db, ids),
		db.execute(sql`
			SELECT DISTINCT ON (endpoint_id) endpoint_id, status, last_status_code, last_error
			FROM event_delivery
			WHERE ${inArray(eventDelivery.endpointId, ids)}
			ORDER BY endpoint_id, created_at DESC, id DESC
		`) as unknown as Promise<
			{
				endpoint_id: string;
				status: DeliveryStatus;
				last_status_code: number | null;
				last_error: DeliveryErrorReason | null;
			}[]
		>
	]);
	const outcomeByEndpoint = new Map(
		outcomes.map((row) => [
			row.endpoint_id,
			{ status: row.status, statusCode: row.last_status_code, reason: row.last_error }
		])
	);

	return rows.map((row) =>
		view(
			row,
			{
				id: row.id,
				name: row.name,
				enabled: row.enabled,
				disabledReason: row.disabledReason,
				lastOutcome: outcomeByEndpoint.get(row.id) ?? null,
				pendingDepth: depths.get(row.id) ?? 0
			},
			filters.get(row.id) ?? []
		)
	);
}

const inFamily = (family: EndpointFamily) => inArray(eventEndpoint.kind, FAMILIES[family].kinds);

const member = (family: EndpointFamily, id: string) =>
	and(eq(eventEndpoint.id, id), inFamily(family));

const familyRows = (db: Db, family: EndpointFamily) =>
	db.select().from(eventEndpoint).where(inFamily(family)).orderBy(eventEndpoint.name);

const memberRow = (db: Db, family: EndpointFamily, id: string) =>
	db.select().from(eventEndpoint).where(member(family, id));

const summary = (row: EndpointRow, state: EndpointState, patterns: string[]): EndpointSummary => ({
	...state,
	host: hostOf(row.url!),
	patterns
});

const channelDetail = (
	row: EndpointRow,
	state: EndpointState,
	filters: string[]
): ChannelDetail => ({
	...state,
	kind: row.kind as ChannelKind,
	channelId: row.channelId!,
	topics: filters.flatMap((filter) => topicOf(filter) ?? []),
	decisions: row.decisions
});

export async function listEndpoints(db: Db): Promise<EndpointSummary[]> {
	return withStates(db, await familyRows(db, 'webhook'), summary);
}

export async function getEndpoint(db: Db, id: string): Promise<EndpointDetail | undefined> {
	const [detail] = await withStates(
		db,
		await memberRow(db, 'webhook', id),
		(row, state, patterns) => ({
			...summary(row, state, patterns),
			url: row.url!,
			secretVersion: row.secretVersion
		})
	);
	return detail;
}

export async function listChannels(db: Db): Promise<ChannelDetail[]> {
	return withStates(db, await familyRows(db, 'channel'), channelDetail);
}

export async function getChannel(db: Db, id: string): Promise<ChannelDetail | undefined> {
	const [detail] = await withStates(db, await memberRow(db, 'channel', id), channelDetail);
	return detail;
}

async function requirePlaceInLog(db: Db): Promise<void> {
	if (!(await activityIdsFit(db))) {
		throw new EndpointInvalid('the activity ids do not fit this database server', 'restored');
	}
}

const settingsMeta = ({ name, kind, patterns, decisions }: ValidEndpoint) => ({
	name,
	kind,
	patterns,
	...(kind !== 'webhook' && { decisions })
});

async function insert(db: Db, valid: ValidEndpoint, actor: EndpointActor): Promise<string> {
	const { patterns, ...values } = valid;
	await requirePlaceInLog(db);

	return db.transaction(async (tx) => {
		// Not zero: a new endpoint must not replay the whole history.
		const head = await streamHead(tx);
		const [row] = await tx
			.insert(eventEndpoint)
			.values({
				...values,
				cursorXid: head.xid,
				cursorSeq: head.seq
			})
			.returning({ id: eventEndpoint.id });
		const id = row!.id;

		await tx
			.insert(eventEndpointFilter)
			.values(patterns.map((pattern) => ({ endpointId: id, pattern })));

		const { kind } = valid;
		await recordEndpointEvent(tx, actor, { id, kind }, 'created', settingsMeta(valid));

		return id;
	});
}

/**
 * The wait and the tries used up belong to what was wrong before. Includes what was given up on since
 * the endpoint began to fail: a failed delivery keeps the time its next try would have had.
 */
async function sendMissed(tx: Db, id: string, failingSince: Date | null): Promise<void> {
	await tx
		.update(eventDelivery)
		.set({ status: 'pending', attempts: 0, nextAttemptAt: sql`now()` })
		.where(
			and(
				eq(eventDelivery.endpointId, id),
				or(
					eq(eventDelivery.status, 'pending'),
					failingSince === null
						? undefined
						: and(
								eq(eventDelivery.status, 'failed'),
								ne(eventDelivery.lastError, 'message_refused'),
								gte(eventDelivery.nextAttemptAt, failingSince)
							)
				)
			)
		);
}

async function replace(
	db: Db,
	family: EndpointFamily,
	id: string,
	valid: ValidEndpoint,
	actor: EndpointActor
): Promise<void> {
	const { patterns, ...values } = valid;

	await db.transaction(async (tx) => {
		const [before] = await memberRow(tx, family, id).for('update');
		if (!before) throw new EndpointInvalid('no such endpoint', 'id');

		const moved = before.url !== values.url || before.channelId !== values.channelId;
		await tx
			.update(eventEndpoint)
			.set({ ...values, ...(moved ? { failingSince: null } : {}) })
			.where(eq(eventEndpoint.id, id));
		if (moved) await sendMissed(tx, id, before.failingSince);

		await tx.delete(eventEndpointFilter).where(eq(eventEndpointFilter.endpointId, id));
		await tx
			.insert(eventEndpointFilter)
			.values(patterns.map((pattern) => ({ endpointId: id, pattern })));

		const { kind } = valid;
		await recordEndpointEvent(tx, actor, { id, kind }, 'updated', settingsMeta(valid));
	});
}

export async function createEndpoint(
	db: Db,
	input: EndpointInput,
	actor: EndpointActor,
	options?: EndpointOptions
): Promise<string> {
	return insert(db, validWebhook(input, options), actor);
}

export async function updateEndpoint(
	db: Db,
	id: string,
	input: EndpointInput,
	actor: EndpointActor,
	options?: EndpointOptions
): Promise<void> {
	await replace(db, 'webhook', id, validWebhook(input, options), actor);
}

export async function createChannel(
	db: Db,
	input: ChannelInput,
	actor: EndpointActor,
	options?: EndpointOptions
): Promise<string> {
	return insert(db, validChannel(input, options), actor);
}

export async function updateChannel(
	db: Db,
	id: string,
	input: ChannelInput,
	actor: EndpointActor,
	options?: EndpointOptions
): Promise<void> {
	await replace(db, 'channel', id, validChannel(input, options), actor);
}

export async function deleteEndpoint(
	db: Db,
	family: EndpointFamily,
	id: string,
	actor: EndpointActor
): Promise<void> {
	await db.transaction(async (tx) => {
		const [deleted] = await tx
			.delete(eventEndpoint)
			.where(member(family, id))
			.returning({ name: eventEndpoint.name, kind: eventEndpoint.kind });
		if (!deleted) throw new EndpointInvalid('no such endpoint', 'id');

		await recordEndpointEvent(tx, actor, { id, kind: deleted.kind }, 'deleted', deleted);
	});
}

export async function setEndpointEnabled(
	db: Db,
	family: EndpointFamily,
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
			disabledReason: reason,
			// Kept while it is off: it says which deliveries were missed.
			...(input.enabled ? { failingSince: null } : {})
		};

		const [before] = await memberRow(tx, family, id).for('update');
		if (!before) throw new EndpointInvalid('no such endpoint', 'id');

		if (input.enabled && input.skipBacklog) {
			const head = await streamHead(tx);
			values.cursorXid = head.xid;
			values.cursorSeq = head.seq;
		}

		await tx.update(eventEndpoint).set(values).where(eq(eventEndpoint.id, id));

		if (input.enabled && input.skipBacklog) {
			await tx
				.update(eventDelivery)
				.set({ status: 'skipped', lastStatusCode: null, lastError: null })
				.where(and(eq(eventDelivery.endpointId, id), eq(eventDelivery.status, 'pending')));
		} else if (input.enabled) {
			await sendMissed(tx, id, before.failingSince);
		}

		await recordEndpointEvent(tx, actor, { id, kind: before.kind }, 'updated', {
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
			.where(member('webhook', id))
			.returning({ secretVersion: eventEndpoint.secretVersion });
		if (!row) throw new EndpointInvalid('no such endpoint', 'id');

		await recordEndpointEvent(tx, actor, { id, kind: 'webhook' }, 'updated', {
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
		.where(member('webhook', id));
	if (!endpoint) throw new EndpointInvalid('no such endpoint', 'id');

	return { secret: displaySecret(endpointSecret(signingKey, id, endpoint.secretVersion)) };
}

/** `egress.test` is never written to the audit log, so no filter can match it. */
export async function sendTestEvent(
	db: Db,
	family: EndpointFamily,
	id: string,
	options?: EndpointOptions
): Promise<{ statusCode: number | null; reason: DeliveryErrorReason | null }> {
	const [endpoint] = await memberRow(db, family, id);
	if (!endpoint) throw new EndpointInvalid('no such endpoint', 'id');

	const { baseUrl, defaultLocale: locale } = getConfig();

	const outcome = await sendEvent(
		destinationOf(endpoint),
		{
			action: 'egress.test',
			at: new Date(),
			eventId: crypto.randomUUID(),
			seq: '0',
			deliveryId: crypto.randomUUID(),
			subject: null,
			actor: { type: 'staff', id: null },
			verified: false,
			data: {},
			about: null,
			summary: 'Test message from the trust center. Nothing happened.',
			link: `${baseUrl}${localizePath(`${FAMILIES[family].page}/${id}`, locale)}`
		},
		resolved(options)
	);

	return outcome.kind === 'delivered'
		? { statusCode: outcome.statusCode, reason: null }
		: { statusCode: outcome.statusCode, reason: outcome.reason };
}
