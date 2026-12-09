import { sql } from 'drizzle-orm';
import type { Db } from '../../src/lib/server/db';

/**
 * Writes `count` events in ONE transaction whose `seq` values cross a power of
 * ten — 990…1009, or 9990…10009 on a ledger already past a thousand.
 *
 * That is the shape that exposed the readers' text ordering: one transaction
 * means one `xmin`, so the keyset falls through to `seq`, and a `seq` read back
 * as text sorts '1000' before '990'. The sequence is moved forward, never back:
 * the suite shares one ledger and `seq` is unique, so it jumps to just below
 * the next power of ten above everything already written.
 *
 * Returns the `seq` values written, as strings, in numeric order.
 */
export async function writeAcrossDigitBoundary(
	db: Db,
	action: string,
	count = 20
): Promise<string[]> {
	const [row] = (await db.execute(
		sql`SELECT coalesce(max(seq), 0)::text AS seq FROM audit_event`
	)) as unknown as { seq: string }[];

	let boundary = 10n;
	while (boundary <= BigInt(row!.seq) + BigInt(count)) boundary *= 10n;
	const start = boundary - BigInt(count / 2);

	await db.execute(sql`SELECT setval(pg_get_serial_sequence('audit_event', 'seq'), ${start - 1n})`);
	const written = (await db.execute(sql`
		INSERT INTO audit_event (actor_type, action, meta)
		SELECT 'system', ${action}, '{}'::jsonb FROM generate_series(1, ${count})
		RETURNING seq::text AS seq
	`)) as unknown as { seq: string }[];

	return written.map((entry) => entry.seq).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
}
