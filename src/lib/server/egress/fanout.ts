import { eq, sql } from 'drizzle-orm';
import { openStream, selectEvents } from '../audit/stream';
import { eventDelivery, eventEndpoint } from '../db/schema';
import { pendingDepthByEndpoint } from './deliver';
import { matchesPattern, patternsByEndpoint } from './filter';
import type { Db } from '../db';

export const FANOUT_LIMIT = 500;
/** Fan-out outpaces delivery, so without this a catch-up grows the queue without bound. */
export const BACKPRESSURE_THRESHOLD = 1000;

/** Throws `ActivityIdsUnfit` when the stored ids do not fit this server. */
export async function fanOut(tx: Db): Promise<{ enqueued: number; paused: string[] }> {
	const horizon = await openStream(tx);

	const endpoints = await tx
		.select({
			id: eventEndpoint.id,
			cursorXid: eventEndpoint.cursorXid,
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
		const window = (await tx.execute(
			selectEvents(sql`e.id, x.seq::text AS seq, e.action, x.xid::text AS xid`, {
				after: { xid: endpoint.cursorXid, seq: endpoint.cursorSeq },
				upTo: { horizon },
				erasures: false,
				limit: FANOUT_LIMIT
			})
		)) as unknown as { id: string; seq: string; action: string; xid: string }[];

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
				.onConflictDoNothing({
					target: [eventDelivery.endpointId, eventDelivery.auditSeq]
				})
				.returning({ id: eventDelivery.id });
			enqueued += inserted.length;
		}

		// The last row, not `max(seq)`: the window is ordered by `(xid, seq)`.
		const last = window[window.length - 1]!;
		await tx
			.update(eventEndpoint)
			.set({ cursorXid: BigInt(last.xid), cursorSeq: BigInt(last.seq) })
			.where(eq(eventEndpoint.id, endpoint.id));
	}

	return { enqueued, paused };
}
