import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readCursor, buildBatch } from '../../src/lib/server/auditsink/reader';
import { findSkippedEvents } from '../../src/lib/server/auditsink/gaps';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditBatch } from '../../src/lib/server/db/schema';
import { batchRow, seedCursorAtHorizon } from '../helpers/auditsink';
import { awaitHorizon } from '../helpers/horizon';
import { writeAcrossDigitBoundary } from '../helpers/seq-boundary';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL ?? '';
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

beforeEach(async () => {
	// The batch tables refuse DELETE and TRUNCATE by design (spec §2.1); the
	// fixture reset crosses the trigger explicitly, as the sibling suites do.
	await db.execute(sql`ALTER TABLE audit_batch DISABLE TRIGGER USER`);
	await db.execute(sql`ALTER TABLE audit_batch_shipment DISABLE TRIGGER USER`);
	await db.execute(sql`TRUNCATE TABLE audit_batch_shipment, audit_batch`);
	await db.execute(sql`ALTER TABLE audit_batch_shipment ENABLE TRIGGER USER`);
	await db.execute(sql`ALTER TABLE audit_batch ENABLE TRIGGER USER`);
	await awaitHorizon(db);
});

/** The `xmin` a written row carries, which the keyset and the check both read. */
async function xminOf(seq: string): Promise<bigint> {
	const [row] = (await db.execute(
		sql`SELECT xmin::text AS xmin FROM audit_event WHERE seq = ${BigInt(seq)}`
	)) as unknown as { xmin: string }[];
	return BigInt(row!.xmin);
}

describe('findSkippedEvents', () => {
	it('finds exactly the rows the old text ordering left behind its cursor', async () => {
		// The state #85 fixed, rebuilt as the old reader recorded it: one
		// transaction writes 990…1009 (or the same shape higher up), and a window
		// of seven sorted as text takes '1000'…'1006', so the cursor is 1006 and
		// 990…999 sit behind it, in no batch.
		await seedCursorAtHorizon(db);
		const marker = `gaps-${crypto.randomUUID()}`;
		const written = await writeAcrossDigitBoundary(db, marker);
		const textOrder = [...written].sort();
		const cursorSeq = textOrder[6]!;
		const head = await readCursor(db);

		await db.insert(auditBatch).values({
			...batchRow({
				prev: [head.xmin, head.seq],
				cursor: [await xminOf(cursorSeq), BigInt(cursorSeq)],
				rowCount: 7
			})
		});

		const skipped = (await findSkippedEvents(db)).filter((event) => event.action === marker);

		expect(skipped.map((event) => event.seq)).toEqual(
			written.filter((seq) => BigInt(seq) < BigInt(cursorSeq) && seq > cursorSeq)
		);
		// The ten below the boundary, in this shape; named so the expectation
		// above cannot pass by being empty.
		expect(skipped).toHaveLength(10);
		expect(skipped[0]!.at).toBeInstanceOf(Date);
	});

	it('finds nothing in batches the fixed reader cut over the same shape', async () => {
		await seedCursorAtHorizon(db);
		const marker = `gaps-fixed-${crypto.randomUUID()}`;
		await writeAcrossDigitBoundary(db, marker);
		await awaitHorizon(db);

		for (let round = 0; round < 10; round++) {
			const batch = await buildBatch(db, { batchRows: 7, maxAgeMs: 0, maxBytes: 8 * 1024 * 1024 });
			if (!batch) break;
		}

		expect((await findSkippedEvents(db)).filter((event) => event.action === marker)).toEqual([]);
	});
});
