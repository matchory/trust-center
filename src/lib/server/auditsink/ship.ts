import { and, eq, sql } from 'drizzle-orm';
import { auditBatch, auditBatchShipment } from '../db/schema';
import { selectEvents } from '../audit/stream';
import { recordAuditSinkBatch, recordAuditSinkDigestMismatch } from '../telemetry';
import { AUDIT_SELECT, buildManifest, seqRange, serializeBatch } from './serialize';
import { SinkError } from './port';
import type { AuditSinkAdapter, SinkBatch } from './port';
import type { AuditRowText } from './serialize';
import type { ShipmentErrorReason, SinkName } from '../db/schema';
import type { Db } from '../db';

export { SinkError };

const BACKOFF_BASE_MS = 60_000;
const BACKOFF_CAP_MS = 60 * 60_000;

export interface ClaimedShipment {
	batchId: string;
	sink: SinkName;
	attempts: number;
}

/** No attempt ceiling: the audit sink may never give up on a batch. */
export function backoffMs(attempts: number): number {
	return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_CAP_MS);
}

export function classifyError(cause: unknown): {
	reason: ShipmentErrorReason;
	statusCode?: number;
} {
	if (cause instanceof SinkError) return { reason: cause.reason, statusCode: cause.statusCode };
	if (cause instanceof DOMException && cause.name === 'AbortError') return { reason: 'timeout' };

	// fetch reports a TLS failure as a generic TypeError, with the code in its cause.
	const code = (cause as { cause?: { code?: string } })?.cause?.code;
	if (typeof code === 'string' && /CERT|SSL|TLS|VERIFY/i.test(code)) return { reason: 'tls' };

	return { reason: 'network' };
}

/** Not from shipment rows: a batch that is not claimed yet has none. */
export async function pendingShipments(
	db: Db,
	sink: SinkName
): Promise<{ count: number; oldestAt: Date | null }> {
	const rows = (await db.execute(sql`
		SELECT count(*)::int AS depth, min(b.created_at) AS oldest_at
		FROM audit_batch b
		WHERE b.row_count > 0
		  AND NOT EXISTS (
		    SELECT 1 FROM audit_batch_shipment sh
		    WHERE sh.batch_id = b.id AND sh.sink = ${sink} AND sh.shipped_at IS NOT NULL
		  )
	`)) as unknown as { depth: number; oldest_at: Date | string | null }[];

	const row = rows[0];

	return {
		count: row?.depth ?? 0,
		oldestAt: row?.oldest_at ? new Date(row.oldest_at) : null
	};
}

export async function claimShipments(
	tx: Db,
	sinks: readonly SinkName[],
	limit: number
): Promise<ClaimedShipment[]> {
	if (sinks.length === 0) return [];

	await tx.execute(sql`
		INSERT INTO audit_batch_shipment (batch_id, sink)
		SELECT b.id, s.sink
		FROM audit_batch b
		CROSS JOIN unnest(${sql.param(sinks as string[])}::text[]) AS s(sink)
		-- A batch of no rows has nothing to ship, and its shipment row could never be deleted.
		WHERE b.row_count > 0
		  AND NOT EXISTS (
		    SELECT 1 FROM audit_batch_shipment sh
		    WHERE sh.batch_id = b.id AND sh.sink = s.sink
		  )
		ORDER BY b.cursor_xid, b.cursor_seq
		LIMIT ${limit}
		ON CONFLICT (batch_id, sink) DO NOTHING
	`);

	const claimed = (await tx.execute(sql`
		UPDATE audit_batch_shipment AS s
		SET next_attempt_at = now() + interval '5 minutes'
		FROM (
			SELECT sh.batch_id, sh.sink
			FROM audit_batch_shipment sh
			JOIN audit_batch b ON b.id = sh.batch_id
			WHERE sh.shipped_at IS NULL
			  AND sh.next_attempt_at <= now()
			  AND sh.sink = ANY(${sql.param(sinks as string[])}::text[])
			ORDER BY b.cursor_xid, b.cursor_seq
			LIMIT ${limit}
			FOR UPDATE OF sh SKIP LOCKED
		) AS due
		WHERE s.batch_id = due.batch_id AND s.sink = due.sink
		RETURNING s.batch_id, s.sink, s.attempts
	`)) as unknown as { batch_id: string; sink: SinkName; attempts: number }[];

	return claimed.map((row) => ({
		batchId: row.batch_id,
		sink: row.sink,
		attempts: Number(row.attempts)
	}));
}

/** The same rows as when it was cut, but with what an erasure has cleared since missing from them. */
export async function rebuildBatch(db: Db, batchId: string): Promise<SinkBatch> {
	const [meta] = await db.select().from(auditBatch).where(eq(auditBatch.id, batchId)).limit(1);
	if (!meta) throw new SinkError('config');

	const prevCursor = { xid: meta.prevCursorXid, seq: meta.prevCursorSeq };
	const cursor = { xid: meta.cursorXid, seq: meta.cursorSeq };
	const rows = (await db.execute(
		selectEvents(sql.raw(AUDIT_SELECT), {
			after: prevCursor,
			upTo: { through: cursor },
			erasures: true
		})
	)) as unknown as AuditRowText[];

	const { body, digest } = serializeBatch(rows);
	const { min: minSeq, max: maxSeq } = seqRange(rows);

	// Expected after an erasure. Counted here, not per sink, so one erasure is not counted twice.
	if (digest !== meta.digest) recordAuditSinkDigestMismatch();

	return {
		id: meta.id,
		body,
		digest,
		manifest: buildManifest({
			id: meta.id,
			createdAt: meta.createdAt.toISOString(),
			prevCursor,
			cursor,
			rowCount: rows.length,
			minSeq,
			maxSeq,
			byteCount: body.byteLength,
			digest
		})
	};
}

export async function shipClaimed(
	db: Db,
	claimed: readonly ClaimedShipment[],
	adapters: readonly AuditSinkAdapter[],
	prebuilt: ReadonlyMap<string, SinkBatch>
): Promise<void> {
	const bySink = new Map<SinkName, ClaimedShipment[]>();
	for (const shipment of claimed) {
		const list = bySink.get(shipment.sink) ?? [];
		list.push(shipment);
		bySink.set(shipment.sink, list);
	}

	await Promise.all(
		adapters.map(async (adapter) => {
			for (const shipment of bySink.get(adapter.name) ?? []) {
				try {
					// Inside the try, so a failed rebuild does not abandon the batches after it.
					const batch =
						prebuilt.get(shipment.batchId) ?? (await rebuildBatch(db, shipment.batchId));
					const objectKey = await adapter.ship(batch);
					recordAuditSinkBatch({ sink: adapter.name, outcome: 'shipped' });

					await db
						.update(auditBatchShipment)
						.set({
							shippedAt: new Date(),
							digest: batch.digest,
							attempts: shipment.attempts + 1,
							lastError: null,
							lastStatusCode: null,
							objectKey
						})
						.where(
							and(
								eq(auditBatchShipment.batchId, shipment.batchId),
								eq(auditBatchShipment.sink, adapter.name)
							)
						);
				} catch (cause) {
					const { reason, statusCode } = classifyError(cause);
					const attempts = shipment.attempts + 1;
					recordAuditSinkBatch({ sink: adapter.name, outcome: 'failed' });

					await db
						.update(auditBatchShipment)
						.set({
							attempts,
							lastError: reason,
							lastStatusCode: statusCode ?? null,
							nextAttemptAt: new Date(Date.now() + backoffMs(attempts))
						})
						.where(
							and(
								eq(auditBatchShipment.batchId, shipment.batchId),
								eq(auditBatchShipment.sink, adapter.name)
							)
						);

					return;
				}
			}
		})
	);
}
