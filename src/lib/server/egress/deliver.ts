import { SpanKind } from '@opentelemetry/api';
import { staleDisableReason } from '../../egress-reasons';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { recordEvent } from '../audit';
import {
	auditEvent,
	eventDelivery,
	eventEndpoint,
	type DeliveryErrorReason,
	type EgressFormat
} from '../db/schema';
import { recordEgressDelivery, withSpan } from '../telemetry';
import { backoffMinutes, MAX_ATTEMPTS, postEvent } from './client';
import type { AllowEntry, LookupAll } from './destination';
import { enrichEvent, type EnrichOutcome } from './enrich';
import { formatEvent, requiresSigning } from './format';
import { eventHeaders } from './secret';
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
	endpoint: { url: string; format: EgressFormat; secretVersion: number };
}

export interface DeliverOptions {
	baseUrl: string;
	locale: string;
	signingKey: string | undefined;
	allow: readonly AllowEntry[];
	enabled: boolean;
	lookup?: LookupAll;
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
		       e.url, e.format, e.secret_version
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
		url: string;
		format: EgressFormat;
		secret_version: number;
	}[];

	if (rows.length === 0) return [];

	await tx
		.update(eventDelivery)
		.set({ nextAttemptAt: sql`now() + interval '5 minutes'` })
		.where(
			inArray(
				eventDelivery.id,
				rows.map((row) => row.id)
			)
		);

	return rows.map((row) => ({
		id: row.id,
		endpointId: row.endpoint_id,
		auditSeq: BigInt(row.audit_seq),
		auditId: row.audit_id,
		attempts: Number(row.attempts),
		endpoint: { url: row.url, format: row.format, secretVersion: row.secret_version }
	}));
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

		const model = { ...enriched.model, deliveryId: row.id };
		const { body, contentType } = formatEvent(row.endpoint.format, model);

		if (requiresSigning(row.endpoint.format) && options.signingKey === undefined) {
			await recordFailure(db, row, null, 'signing_key_missing', false, null);
			record('failed');
			failed++;
			continue;
		}

		const headers = eventHeaders({
			action: model.action,
			deliveryId: row.id,
			endpointId: row.endpointId,
			secretVersion: row.endpoint.secretVersion,
			signingKey: options.signingKey,
			body
		});

		const outcome = await withSpan(
			'event deliver',
			{
				'egress.endpoint_id': row.endpointId,
				'egress.action': model.action,
				'egress.format': row.endpoint.format,
				'egress.attempt': row.attempts + 1
			},
			async (span) => {
				const result = await postEvent({
					url: row.endpoint.url,
					enabled: options.enabled,
					allow: options.allow,
					body,
					contentType,
					headers,
					lookup: options.lookup
				});

				if (result.statusCode !== null) {
					span.setAttribute('http.response.status_code', result.statusCode);
				}
				return result;
			},
			SpanKind.CLIENT
		);

		if (outcome.kind === 'delivered') {
			await db.transaction(async (tx) => {
				await tx
					.update(eventDelivery)
					.set({
						status: 'delivered',
						attempts: row.attempts + 1,
						lastStatusCode: outcome.statusCode,
						lastError: null,
						deliveredAt: new Date()
					})
					.where(eq(eventDelivery.id, row.id));
				// No audit event: it would match the endpoint's own filter and recur.
				await tx
					.update(eventEndpoint)
					.set({ lastSuccessAt: new Date() })
					.where(eq(eventEndpoint.id, row.endpointId));
			});
			record('delivered');
			delivered++;
			continue;
		}

		await recordFailure(
			db,
			row,
			outcome.statusCode,
			outcome.reason,
			outcome.retryable,
			outcome.retryAfterSeconds
		);
		record('failed');
		failed++;
	}

	return { delivered, failed, skipped };
}

export const DISABLE_AFTER_HOURS = 24;

/** By time, as one busy batch reaches any failure count. An endpoint without attempts stays on. */
export async function disableStaleEndpoints(db: Db): Promise<{ disabled: string[] }> {
	const stale = (await db.execute(sql`
		SELECT e.id, e.name, e.format,
		       (SELECT d.last_status_code FROM event_delivery d
		         WHERE d.endpoint_id = e.id AND d.status IN ('failed', 'pending')
		         ORDER BY d.created_at DESC LIMIT 1) AS last_status_code
		FROM event_endpoint e
		WHERE e.enabled = true
		  AND coalesce(e.last_success_at, e.created_at) < now() - make_interval(hours => ${DISABLE_AFTER_HOURS})
		  AND EXISTS (
		    SELECT 1 FROM event_delivery d
		    WHERE d.endpoint_id = e.id
		      AND d.attempts > 0
		      AND d.created_at > now() - make_interval(hours => ${DISABLE_AFTER_HOURS})
		  )
	`)) as unknown as { id: string; name: string; format: string; last_status_code: number | null }[];

	const disabled: string[] = [];

	for (const endpoint of stale) {
		const reason = staleDisableReason(DISABLE_AFTER_HOURS);

		const wrote = await db.transaction(async (tx) => {
			// Compare-and-set: ticks can overlap, and only one may write the audit event.
			const claimed = await tx
				.update(eventEndpoint)
				.set({ enabled: false, disabledAt: new Date(), disabledReason: reason })
				.where(and(eq(eventEndpoint.id, endpoint.id), eq(eventEndpoint.enabled, true)))
				.returning({ id: eventEndpoint.id });

			if (claimed.length === 0) return false;

			await recordEvent(tx, {
				action: 'event_endpoint.disabled',
				actor: { type: 'system', id: null },
				subjectType: 'event_endpoint',
				subjectId: endpoint.id,
				meta: {
					name: endpoint.name,
					format: endpoint.format,
					reason,
					lastStatusCode: endpoint.last_status_code
				}
			});

			return true;
		});

		if (wrote) disabled.push(endpoint.id);
	}

	return { disabled };
}

async function markSkipped(db: Db, id: string): Promise<void> {
	await db
		.update(eventDelivery)
		.set({ status: 'skipped', lastStatusCode: null, lastError: null })
		.where(eq(eventDelivery.id, id));
}

async function recordFailure(
	db: Db,
	row: ClaimedDelivery,
	statusCode: number | null,
	reason: DeliveryErrorReason,
	retryable: boolean,
	retryAfterSeconds: number | null
): Promise<void> {
	const attempts = row.attempts + 1;
	const giveUp = !retryable || attempts >= MAX_ATTEMPTS;
	const delayMinutes = backoffMinutes(attempts);

	await db.execute(sql`
		UPDATE event_delivery
		SET status = ${giveUp ? 'failed' : 'pending'},
		    attempts = ${attempts},
		    last_status_code = ${statusCode},
		    last_error = ${reason},
		    next_attempt_at = ${
					retryAfterSeconds !== null
						? sql`now() + make_interval(secs => ${retryAfterSeconds})`
						: sql`now() + make_interval(mins => ${delayMinutes})`
				}
		WHERE id = ${row.id}::uuid
	`);
}
