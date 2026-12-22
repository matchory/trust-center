import { eq, sql } from 'drizzle-orm';
import { currentHorizon } from '../audit';
import { eventDelivery, eventEndpoint } from '../db/schema';
import { pendingDepthByEndpoint } from './deliver';
import { matchesPattern, patternsByEndpoint } from './filter';
import type { Db } from '../db';

export const FANOUT_LIMIT = 500;
/** Fan-out outpaces delivery, so without this a catch-up grows the queue without bound. */
export const BACKPRESSURE_THRESHOLD = 1000;

/**
 * Keyset on `(xmin, seq)`: `seq` is taken at INSERT but visible at COMMIT, so a `seq` cursor would
 * skip events. It may only move to rows below this tick's horizon.
 */
export async function fanOut(tx: Db): Promise<{ enqueued: number; paused: string[] }> {
	const horizon = await currentHorizon(tx);

	const endpoints = await tx
		.select({
			id: eventEndpoint.id,
			cursorXmin: eventEndpoint.cursorXmin,
			cursorSeq: eventEndpoint.cursorSeq
		})
		.from(eventEndpoint)
		.where(eq(eventEndpoint.enabled, true));

	let enqueued = 0;
	const paused: string[] = [];

	if (endpoints.length === 0) return { enqueued, paused };

	const endpointIds = endpoints.map((endpoint) => endpoint.id);

	const depths = await pendingDepthByEndpoint(tx);
	const patterns = await patternsByEndpoint(tx, endpointIds);

	for (const endpoint of endpoints) {
		if ((depths.get(endpoint.id) ?? 0) > BACKPRESSURE_THRESHOLD) {
			paused.push(endpoint.id);
			continue;
		}

		const endpointPatterns = patterns.get(endpoint.id) ?? [];

		// Read without the filter, so the cursor also passes events that do not match.
		const window = (await tx.execute(sql`
			SELECT id, seq, action, xmin::text::bigint AS xmin
			FROM audit_event
			WHERE xmin::text::bigint < ${horizon}
			  AND (xmin::text::bigint, seq) > (${endpoint.cursorXmin}, ${endpoint.cursorSeq})
			ORDER BY xmin::text::bigint, seq
			LIMIT ${FANOUT_LIMIT}
		`)) as unknown as { id: string; seq: string; action: string; xmin: string }[];

		if (window.length === 0) continue;

		const matching =
			endpointPatterns.length === 0
				? []
				: window.filter((row) =>
						endpointPatterns.some((pattern) => matchesPattern(pattern, row.action))
					);

		if (matching.length > 0) {
			const inserted = await tx
				.insert(eventDelivery)
				.values(
					matching.map((row) => ({
						endpointId: endpoint.id,
						auditSeq: BigInt(row.seq),
						auditId: row.id
					}))
				)
				// Absorbs the re-scan after an erasure UPDATE, which bumps a row's xmin above the cursor.
				.onConflictDoNothing({
					target: [eventDelivery.endpointId, eventDelivery.auditSeq]
				})
				.returning({ id: eventDelivery.id });
			enqueued += inserted.length;
		}

		// The last row, not `max(seq)`: the window is ordered by `(xmin, seq)`.
		const last = window[window.length - 1]!;
		await tx
			.update(eventEndpoint)
			.set({ cursorXmin: BigInt(last.xmin), cursorSeq: BigInt(last.seq) })
			.where(eq(eventEndpoint.id, endpoint.id));
	}

	return { enqueued, paused };
}
