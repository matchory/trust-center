import { sql } from 'drizzle-orm';
import { seqRange } from '../auditsink/serialize';
import type { Db } from '../db';

/**
 * One row per token per day (spec §8.2). Not the audit log: `audit_event`
 * forbids DELETE and `retention.ts` does not sweep it, so a consumer polling
 * every minute would write permanent rows forever. This table is ordinary,
 * because it is operational evidence about an integration rather than a record
 * of a decision about a person.
 *
 * One upsert, in the shape `ratelimit.ts` uses, on a path that already performs
 * one for the limiter. `LEAST`/`GREATEST` ignore NULL, so a poll that returned
 * nothing increments the count and leaves the span alone.
 *
 * Takes `{ seq }` and not `ActivityRow`: the span is all this reads, and a
 * narrower parameter is what lets a caller — or a test — hand it the rows it
 * has without inventing the columns it does not.
 */
export async function recordRead(
	db: Db,
	input: { tokenId: string; events: readonly { seq: string }[] }
): Promise<void> {
	// `seqRange` returns 0n/0n for an empty list, which is a span this table
	// must not record: null is "the token saw nothing today", 0 is not.
	const span = input.events.length > 0 ? seqRange(input.events) : null;

	await db.execute(sql`
		INSERT INTO api_token_read (token_id, day, count, first_seq, last_seq)
		VALUES (${input.tokenId}, current_date, 1, ${span?.min ?? null}, ${span?.max ?? null})
		ON CONFLICT (token_id, day) DO UPDATE SET
			count = api_token_read.count + 1,
			first_seq = LEAST(api_token_read.first_seq, EXCLUDED.first_seq),
			last_seq = GREATEST(api_token_read.last_seq, EXCLUDED.last_seq)
	`);
}
