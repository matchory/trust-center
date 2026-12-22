import { sql } from 'drizzle-orm';
import type { Db } from '../db';

export interface SkippedEvent {
	seq: string;
	at: Date;
	action: string;
}

/**
 * Finds events lost while `buildBatch` ordered `seq` as text, so the text comparisons are
 * deliberate. `row_count` rules out batches that were cut numerically.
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
