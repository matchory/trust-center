import { SpanKind } from '@opentelemetry/api';
import { GONE_DISABLE_REASON, staleDisableReason } from '../../egress-reasons';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { recordEvent } from '../audit';
import { auditEvent, eventDelivery, eventEndpoint, type EndpointKind } from '../db/schema';
import { recordEgressDelivery, withSpan } from '../telemetry';
import { failure, MAX_ATTEMPTS, retryDelaySeconds, type Failure } from './client';
import { enrichEvent, type EnrichOutcome } from './enrich';
import { endpointAction, endpointSubject } from './family';
import { storeMessage } from './messages';
import {
	acceptsClicks,
	destinationOf,
	sendEvent,
	type Destination,
	type SendOptions
} from './send';
import type { Db } from '../db';

export const CLAIM_LIMIT = 25;
/** Keeps one unresponsive endpoint from taking a whole tick. */
export const PER_ENDPOINT_LIMIT = 5;

export async function pendingDeliveryCount(db: Db): Promise<number> {
	const [row] = await db
		.select({ depth: sql<number>`count(*)::int` })
		.from(eventDelivery)
		.where(eq(eventDelivery.status, 'pending'));

	return row?.depth ?? 0;
}

export async function pendingDepthByEndpoint(
	db: Db,
	ids?: readonly string[]
): Promise<Map<string, number>> {
	const rows = await db
		.select({ endpointId: eventDelivery.endpointId, depth: sql<number>`count(*)::int` })
		.from(eventDelivery)
		.where(
			ids
				? and(inArray(eventDelivery.endpointId, ids), eq(eventDelivery.status, 'pending'))
				: eq(eventDelivery.status, 'pending')
		)
		.groupBy(eventDelivery.endpointId);

	return new Map(rows.map((row) => [row.endpointId, row.depth]));
}

export interface ClaimedDelivery {
	id: string;
	endpointId: string;
	auditSeq: bigint;
	auditId: string;
	attempts: number;
	/** `next_attempt_at` as this claim set it: another value means the row is no longer ours. */
	claim: string;
	name: string;
	endpoint: Destination;
}

export interface DeliverOptions extends SendOptions {
	baseUrl: string;
	locale: string;
}

/** Phase two holds no lock; pushing `next_attempt_at` forward is what keeps rows claimed. */
export async function claimDeliveries(tx: Db): Promise<ClaimedDelivery[]> {
	// Two queries: Postgres refuses `FOR UPDATE` in a SELECT with a window function.
	const candidates = (await tx.execute(sql`
		SELECT id FROM (
			SELECT d.id, d.next_attempt_at,
			       row_number() OVER (PARTITION BY d.endpoint_id ORDER BY d.next_attempt_at, d.audit_seq) AS rank
			FROM event_delivery d
			JOIN event_endpoint e ON e.id = d.endpoint_id
			WHERE d.status = 'pending' AND d.next_attempt_at <= now() AND e.enabled = true
		) ranked
		WHERE rank <= ${PER_ENDPOINT_LIMIT}
		ORDER BY next_attempt_at
		LIMIT ${CLAIM_LIMIT}
	`)) as unknown as { id: string }[];

	if (candidates.length === 0) return [];

	// Checked again: each statement has its own snapshot, and an endpoint may just have been
	// disabled.
	const rows = (await tx.execute(sql`
		SELECT d.id, d.endpoint_id, d.audit_seq, d.audit_id, d.attempts,
		       e.name, e.kind, e.url, e.channel_id, e.secret_version, e.decisions
		FROM event_delivery d
		JOIN event_endpoint e ON e.id = d.endpoint_id
		WHERE d.id = ANY(${sql.param(candidates.map((row) => row.id))}::uuid[])
		  AND d.status = 'pending' AND d.next_attempt_at <= now() AND e.enabled = true
		ORDER BY d.next_attempt_at
		FOR UPDATE OF d SKIP LOCKED
	`)) as unknown as {
		id: string;
		endpoint_id: string;
		audit_seq: string;
		audit_id: string;
		attempts: number;
		name: string;
		kind: EndpointKind;
		url: string | null;
		channel_id: string | null;
		secret_version: number;
		decisions: boolean;
	}[];

	if (rows.length === 0) return [];

	const [claimed] = await tx
		.update(eventDelivery)
		.set({ nextAttemptAt: sql`now() + interval '15 minutes'` })
		.where(
			inArray(
				eventDelivery.id,
				rows.map((row) => row.id)
			)
		)
		.returning({ claim: sql<string>`${eventDelivery.nextAttemptAt}::text` });

	return rows.map((row) => ({
		id: row.id,
		endpointId: row.endpoint_id,
		auditSeq: BigInt(row.audit_seq),
		auditId: row.audit_id,
		attempts: Number(row.attempts),
		claim: claimed!.claim,
		name: row.name,
		endpoint: destinationOf({
			id: row.endpoint_id,
			kind: row.kind,
			url: row.url,
			channelId: row.channel_id,
			secretVersion: row.secret_version,
			decisions: row.decisions
		})
	}));
}

const underClaim = (row: ClaimedDelivery) =>
	and(
		eq(eventDelivery.id, row.id),
		eq(eventDelivery.status, 'pending'),
		sql`${eventDelivery.nextAttemptAt} = ${row.claim}::timestamptz`
	);

/** Sending a batch takes minutes, in which its endpoint may be disabled, corrected or deleted. */
async function stillClaimed(db: Db, row: ClaimedDelivery): Promise<boolean> {
	const [held] = await db
		.select({ id: eventDelivery.id })
		.from(eventDelivery)
		.innerJoin(eventEndpoint, eq(eventEndpoint.id, eventDelivery.endpointId))
		.where(
			and(
				underClaim(row),
				eq(eventEndpoint.enabled, true),
				// A save that commits while the claim runs can leave it with the address from before.
				row.endpoint.kind === 'webhook'
					? eq(eventEndpoint.url, row.endpoint.url)
					: eq(eventEndpoint.channelId, row.endpoint.channelId)
			)
		);
	return held !== undefined;
}

export async function deliverClaimed(
	db: Db,
	claimed: readonly ClaimedDelivery[],
	options: DeliverOptions
): Promise<{ delivered: number; failed: number; skipped: number }> {
	let delivered = 0;
	let failed = 0;
	let skipped = 0;

	// Through the query builder: `enrichEvent` would read raw snake_case rows as undefined.
	const auditRows =
		claimed.length === 0
			? []
			: await db
					.select()
					.from(auditEvent)
					.where(inArray(auditEvent.seq, [...new Set(claimed.map((row) => row.auditSeq))]));
	const audits = new Map(auditRows.map((audit) => [audit.seq, audit]));

	// Lives for one batch only, so a retry renders from live state.
	const enrichments = new Map<bigint, EnrichOutcome>();

	for (const row of claimed) {
		const started = performance.now();
		const record = (outcome: 'delivered' | 'failed' | 'skipped') =>
			recordEgressDelivery({
				endpointId: row.endpointId,
				outcome,
				seconds: (performance.now() - started) / 1000
			});

		const audit = audits.get(row.auditSeq);

		if (!audit) {
			await markSkipped(db, row.id);
			record('skipped');
			skipped++;
			continue;
		}

		let enriched = enrichments.get(row.auditSeq);
		if (!enriched) {
			enriched = await enrichEvent(db, audit, {
				baseUrl: options.baseUrl,
				locale: options.locale
			});
			enrichments.set(row.auditSeq, enriched);
		}

		if (enriched.kind === 'skip') {
			await markSkipped(db, row.id);
			record('skipped');
			skipped++;
			continue;
		}

		if (!(await stillClaimed(db, row))) continue;

		const { endpoint } = row;
		const decidable =
			endpoint.kind !== 'webhook' &&
			endpoint.decisions &&
			acceptsClicks(options.channels, endpoint.kind);
		const model = {
			...enriched.model,
			deliveryId: row.id,
			decisions: decidable ? enriched.model.about?.decisions : undefined
		};

		const outcome = await withSpan(
			'event deliver',
			{
				'egress.endpoint_id': row.endpointId,
				'egress.action': model.action,
				'egress.kind': row.endpoint.kind,
				'egress.attempt': row.attempts + 1
			},
			async (span) => {
				const result = await sendEvent(row.endpoint, model, options).catch((cause: unknown) => {
					// Thrown further, it would hold up the rest of the batch on every tick.
					console.error(
						JSON.stringify({
							level: 'error',
							job: 'egress:deliver',
							message: 'a delivery threw before it was sent',
							code: (cause as { code?: string } | null)?.code
						})
					);
					return failure('network');
				});

				if (result.statusCode !== null) {
					span.setAttribute('http.response.status_code', result.statusCode);
				}
				return result;
			},
			SpanKind.CLIENT
		);

		if (outcome.kind === 'delivered') {
			await storeMessage(db, row.endpoint, model, outcome.message);
			await db.transaction(async (tx) => {
				// The endpoint first, everywhere: saving one locks it and then its deliveries.
				// No audit event: it would match the endpoint's own filter and recur.
				await lockEndpoint(tx, row.endpointId);
				const settled = await tx
					.update(eventDelivery)
					.set({
						status: 'delivered',
						attempts: row.attempts + 1,
						lastStatusCode: outcome.statusCode,
						lastError: null,
						deliveredAt: new Date()
					})
					.where(underClaim(row))
					.returning({ id: eventDelivery.id });
				if (settled.length === 0) return;

				await tx
					.update(eventEndpoint)
					.set({ failingSince: null })
					.where(eq(eventEndpoint.id, row.endpointId));
			});
			record('delivered');
			delivered++;
			continue;
		}

		await recordFailure(db, row, outcome);
		record('failed');
		failed++;
	}

	return { delivered, failed, skipped };
}

async function lockEndpoint(tx: Db, id: string): Promise<{ enabled: boolean } | undefined> {
	const [endpoint] = await tx
		.select({ enabled: eventEndpoint.enabled })
		.from(eventEndpoint)
		.where(eq(eventEndpoint.id, id))
		.for('update');
	return endpoint;
}

async function markSkipped(db: Db, id: string): Promise<void> {
	await db
		.update(eventDelivery)
		.set({ status: 'skipped', lastStatusCode: null, lastError: null })
		.where(eq(eventDelivery.id, id));
}

/** Longer than one delivery is retried, so a single failing delivery cannot switch it off. */
const DISABLE_AFTER_HOURS = 120;

/** Above the longest wait between two tries, so only an endpoint with nothing to send is quiet. */
const QUIET_HOURS = 48;

async function recordFailure(db: Db, row: ClaimedDelivery, outcome: Failure): Promise<void> {
	const { endpointId, name } = row;
	const attempts = row.attempts + 1;
	const giveUp = !outcome.retryable || outcome.gone || attempts >= MAX_ATTEMPTS;

	await db.transaction(async (tx) => {
		const endpoint = await lockEndpoint(tx, endpointId);
		const settled = await tx
			.update(eventDelivery)
			.set({
				status: giveUp ? 'failed' : 'pending',
				attempts,
				lastStatusCode: outcome.statusCode,
				lastError: outcome.reason,
				nextAttemptAt: sql`now() + make_interval(secs => ${retryDelaySeconds(attempts, outcome.retryAfterSeconds)})`
			})
			.where(underClaim(row))
			.returning({ id: eventDelivery.id });

		// Without the claim it was an address since corrected that failed. A refused message says
		// nothing about the channel.
		if (settled.length === 0 || !endpoint?.enabled || outcome.reason === 'message_refused') return;

		const [run] = await tx
			.update(eventEndpoint)
			.set({
				failingSince: sql`coalesce(
					CASE WHEN ${eventEndpoint.lastFailureAt} > now() - make_interval(hours => ${QUIET_HOURS})
						THEN ${eventEndpoint.failingSince} END,
					now())`,
				lastFailureAt: sql`now()`
			})
			.where(eq(eventEndpoint.id, endpointId))
			.returning({
				stale: sql<boolean>`${eventEndpoint.failingSince} < now() - make_interval(hours => ${DISABLE_AFTER_HOURS})`
			});
		if (!outcome.gone && !run!.stale) return;

		const reason = outcome.gone ? GONE_DISABLE_REASON : staleDisableReason(DISABLE_AFTER_HOURS);
		await tx
			.update(eventEndpoint)
			.set({ enabled: false, disabledAt: new Date(), disabledReason: reason })
			.where(eq(eventEndpoint.id, endpointId));

		const { kind } = row.endpoint;
		await recordEvent(tx, {
			action: endpointAction(kind, 'disabled'),
			subjectType: endpointSubject(kind),
			actor: { type: 'system', id: null },
			subjectId: endpointId,
			meta: { name, kind, reason, lastStatusCode: outcome.statusCode }
		});
	});
}
