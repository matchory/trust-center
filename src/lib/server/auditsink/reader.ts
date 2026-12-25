import { sql } from 'drizzle-orm';
import { openStream, selectEvents, STREAM_START } from '../audit/stream';
import { auditBatch } from '../db/schema';
import { AUDIT_SELECT, buildManifest, seqRange, serializeBatch } from './serialize';
import type { AuditRowText } from './serialize';
import type { StreamPosition } from '../audit/stream';
import type { SinkBatch } from './port';
import type { Db } from '../db';

export interface ReaderOptions {
	batchRows: number;
	maxAgeMs: number;
	maxBytes: number;
}

/** The batch table is the cursor, so it can never pass rows that no batch describes. */
export async function readCursor(tx: Db): Promise<StreamPosition> {
	const rows = (await tx.execute(sql`
		SELECT cursor_xid::text AS xid, cursor_seq::text AS seq
		FROM audit_batch
		ORDER BY audit_batch.cursor_xid DESC, audit_batch.cursor_seq DESC
		LIMIT 1
	`)) as unknown as { xid: string; seq: string }[];

	const head = rows[0];
	return head ? { xid: BigInt(head.xid), seq: BigInt(head.seq) } : STREAM_START;
}

/**
 * Waits for a full window or an aged row, as each batch is an undeletable object. Throws
 * `ActivityIdsUnfit` when the stored ids do not fit this server.
 */
export async function buildBatch(tx: Db, options: ReaderOptions): Promise<SinkBatch | null> {
	const [horizon, cursor] = await Promise.all([openStream(tx), readCursor(tx)]);

	const columns = sql`
		${sql.raw(AUDIT_SELECT)},
		x.xid::text AS xid,
		(e.at < now() - make_interval(secs => ${options.maxAgeMs / 1000})) AS aged`;
	const window = (await tx.execute(
		selectEvents(columns, {
			after: cursor,
			upTo: { horizon },
			erasures: true,
			limit: options.batchRows
		})
	)) as unknown as (AuditRowText & { xid: string; aged: boolean })[];

	if (window.length === 0) return null;

	// `meta` is unbounded, so the body has to be capped by bytes too.
	let rows = window;
	let serialized = serializeBatch(rows);

	while (rows.length > 1 && serialized.body.byteLength > options.maxBytes) {
		rows = rows.slice(0, Math.max(1, Math.floor(rows.length / 2)));
		serialized = serializeBatch(rows);
	}

	const full = window.length >= options.batchRows;
	const aged = rows[0]!.aged;
	const overflowed = rows.length < window.length;

	if (!full && !aged && !overflowed) return null;

	const last = rows[rows.length - 1]!;
	const { min: minSeq, max: maxSeq } = seqRange(rows);

	const [inserted] = await tx
		.insert(auditBatch)
		.values({
			prevCursorXid: cursor.xid,
			prevCursorSeq: cursor.seq,
			cursorXid: BigInt(last.xid),
			cursorSeq: BigInt(last.seq),
			rowCount: rows.length,
			minSeq,
			maxSeq,
			byteCount: serialized.body.byteLength,
			digest: serialized.digest
		})
		.returning({ id: auditBatch.id, createdAt: auditBatch.createdAt });

	return {
		id: inserted!.id,
		body: serialized.body,
		digest: serialized.digest,
		manifest: buildManifest({
			id: inserted!.id,
			createdAt: inserted!.createdAt.toISOString(),
			prevCursor: cursor,
			cursor: { xid: BigInt(last.xid), seq: BigInt(last.seq) },
			rowCount: rows.length,
			minSeq,
			maxSeq,
			byteCount: serialized.body.byteLength,
			digest: serialized.digest
		})
	};
}
