import { sql } from 'drizzle-orm';
import { currentHorizon } from '../audit';
import { auditBatch } from '../db/schema';
import { AUDIT_SELECT, buildManifest, seqRange, serializeBatch } from './serialize';
import type { AuditRowText } from './serialize';
import type { SinkBatch } from './port';
import type { Db } from '../db';

export interface ReaderOptions {
	batchRows: number;
	maxAgeMs: number;
	maxBytes: number;
}

/** The batch table is the cursor, so it can never pass rows that no batch describes. */
export async function readCursor(tx: Db): Promise<{ xmin: bigint; seq: bigint }> {
	const rows = (await tx.execute(sql`
		SELECT cursor_xmin::text AS xmin, cursor_seq::text AS seq
		FROM audit_batch
		ORDER BY cursor_xmin DESC, cursor_seq DESC
		LIMIT 1
	`)) as unknown as { xmin: string; seq: string }[];

	const head = rows[0];
	return head ? { xmin: BigInt(head.xmin), seq: BigInt(head.seq) } : { xmin: 0n, seq: 0n };
}

/** Waits for a full window or an aged row, as each batch is an undeletable object. */
export async function buildBatch(tx: Db, options: ReaderOptions): Promise<SinkBatch | null> {
	const [horizon, cursor] = await Promise.all([currentHorizon(tx), readCursor(tx)]);

	const window = (await tx.execute(sql`
		SELECT ${sql.raw(AUDIT_SELECT)},
		       xmin::text::bigint AS xmin,
		       (at < now() - make_interval(secs => ${options.maxAgeMs / 1000})) AS aged
		FROM audit_event
		WHERE xmin::text::bigint < ${horizon}
		  AND (xmin::text::bigint, seq) > (${cursor.xmin}, ${cursor.seq})
		-- Qualified: the projection aliases seq as text, and a bare name here
		-- would sort by that output column ('1000' before '990') while the
		-- keyset above compares the bigint, skipping rows for good.
		ORDER BY xmin::text::bigint, audit_event.seq
		LIMIT ${options.batchRows}
	`)) as unknown as (AuditRowText & { xmin: string; aged: boolean })[];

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
			prevCursorXmin: cursor.xmin,
			prevCursorSeq: cursor.seq,
			cursorXmin: BigInt(last.xmin),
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
			cursor: { xmin: BigInt(last.xmin), seq: BigInt(last.seq) },
			rowCount: rows.length,
			minSeq,
			maxSeq,
			byteCount: serialized.body.byteLength,
			digest: serialized.digest
		})
	};
}
