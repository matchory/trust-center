import { sql } from 'drizzle-orm';
import type { Db } from '../db';

/** One event the archive never received, as the audit log names it. */
export interface SkippedEvent {
	seq: string;
	at: Date;
	action: string;
}

/**
 * The events the archive's former text ordering skipped (backlog
 * `SEQ-ORDER-GAPS`, fixed in #85).
 *
 * Until that fix `buildBatch` sorted each transaction's rows by `seq` as text
 * and set the cursor to the last row in that order, while the keyset compared
 * `seq` as a number. In a batch cut that way, a row was lost precisely when it
 * shares the transaction (`xmin`) of the cursor row, lies numerically below
 * it, and sorts after it as text: behind the cursor, which no later batch reads
 * behind, and outside the batch, which stopped at the cursor in text order.
 *
 * That signature alone also matches a batch the fixed reader cut correctly —
 * a numeric cut at 1003 holds 997…999, which sort after '1003' as text — so a
 * candidate batch is kept only if it was cut in text order, which its recorded
 * `row_count` says: it equals the rows up to the cursor in text order for a
 * text cut, and the rows up to it numerically for a numeric one. A purge since
 * lowers both counts (it rewrites a row's `xmin`, moving it to a later batch),
 * so it can hide a gap in the batch it touched but never invent one: this
 * under-reports after an erasure and never accuses a correct batch.
 *
 * The comparisons are the faulty ones on purpose: `seq::text` in the database's
 * collation, as the old `ORDER BY` used it. On demand only — a join on `xmin`
 * cannot use an index, so the first query reads the whole log once, and each
 * candidate batch costs one more read of its own range.
 */
export async function findSkippedEvents(db: Db): Promise<SkippedEvent[]> {
	const candidates = (await db.execute(sql`
		SELECT b.id::text AS batch_id, e.seq::text AS seq, e.at::text AS at, e.action
		FROM audit_batch b
		JOIN audit_event e
		  ON e.xmin::text::bigint = b.cursor_xmin
		 AND e.seq < b.cursor_seq
		 AND e.seq::text > b.cursor_seq::text
		 AND (e.xmin::text::bigint, e.seq) > (b.prev_cursor_xmin, b.prev_cursor_seq)
		WHERE b.row_count > 0
		ORDER BY e.seq
	`)) as unknown as { batch_id: string; seq: string; at: string; action: string }[];

	const batchIds = [...new Set(candidates.map((row) => row.batch_id))];
	const textCut = new Set<string>();

	for (const id of batchIds) {
		const [counts] = (await db.execute(sql`
			SELECT b.row_count,
			       count(e.seq) FILTER (
			         WHERE (e.xmin::text::bigint, e.seq) <= (b.cursor_xmin, b.cursor_seq)
			       )::int AS numeric_count,
			       count(e.seq) FILTER (
			         WHERE e.xmin::text::bigint < b.cursor_xmin
			            OR (e.xmin::text::bigint = b.cursor_xmin AND e.seq::text <= b.cursor_seq::text)
			       )::int AS text_count
			FROM audit_batch b
			LEFT JOIN audit_event e
			  ON (e.xmin::text::bigint, e.seq) > (b.prev_cursor_xmin, b.prev_cursor_seq)
			 AND e.xmin::text::bigint <= b.cursor_xmin
			WHERE b.id = ${id}::uuid
			GROUP BY b.row_count
		`)) as unknown as { row_count: number; numeric_count: number; text_count: number }[];

		if (
			counts &&
			counts.text_count === counts.row_count &&
			counts.numeric_count > counts.row_count
		) {
			textCut.add(id);
		}
	}

	return candidates
		.filter((row) => textCut.has(row.batch_id))
		.map((row) => ({ seq: row.seq, at: new Date(row.at), action: row.action }));
}
