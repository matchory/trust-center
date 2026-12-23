import { sql } from 'drizzle-orm';
import { seqRange } from '../auditsink/serialize';
import type { Db } from '../db';

/** Not in the audit log, which is never swept: a client polling every minute would fill it. */
export async function recordRead(
	db: Db,
	input: { principalId: string; events: readonly { seq: string }[] }
): Promise<void> {
	// Null means nothing was seen; `seqRange([])` would record a span of 0.
	const span = input.events.length > 0 ? seqRange(input.events) : null;

	await db.execute(sql`
		INSERT INTO service_principal_read (principal_id, day, count, first_seq, last_seq)
		VALUES (${input.principalId}, current_date, 1, ${span?.min ?? null}, ${span?.max ?? null})
		ON CONFLICT (principal_id, day) DO UPDATE SET
			count = service_principal_read.count + 1,
			first_seq = LEAST(service_principal_read.first_seq, EXCLUDED.first_seq),
			last_seq = GREATEST(service_principal_read.last_seq, EXCLUDED.last_seq)
	`);
}
