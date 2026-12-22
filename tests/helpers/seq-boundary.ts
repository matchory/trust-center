import { sql } from 'drizzle-orm';
import type { Db } from '../../src/lib/server/db';

/**
 * One transaction means one `xmin`, so a keyset falls through to `seq`, and '1000' sorts before
 * '990' as text. Only move the sequence forward: the ledger is shared and `seq` is unique.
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
