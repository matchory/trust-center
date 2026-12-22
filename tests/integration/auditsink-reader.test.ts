import { desc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recordEvent } from '../../src/lib/server/audit';
import { buildBatch } from '../../src/lib/server/auditsink/reader';
import { AUDIT_COLUMNS } from '../../src/lib/server/auditsink/serialize';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditBatch, auditBatchShipment, auditEvent } from '../../src/lib/server/db/schema';
import { batchRow, seedCursorAtHorizon } from '../helpers/auditsink';
import { rejectionCause } from '../helpers/db';
import { awaitHorizon } from '../helpers/horizon';
import { writeAcrossDigitBoundary } from '../helpers/seq-boundary';

let db: Db;
let close: () => Promise<void>;
let url: string;

beforeAll(() => {
	url = process.env.TEST_DATABASE_URL ?? '';
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

beforeEach(async () => {
	// The batch tables refuse DELETE and TRUNCATE.
	await db.execute(sql`ALTER TABLE audit_batch DISABLE TRIGGER USER`);
	await db.execute(sql`ALTER TABLE audit_batch_shipment DISABLE TRIGGER USER`);
	await db.execute(sql`TRUNCATE TABLE audit_batch_shipment, audit_batch`);
	await db.execute(sql`ALTER TABLE audit_batch_shipment ENABLE TRIGGER USER`);
	await db.execute(sql`ALTER TABLE audit_batch ENABLE TRIGGER USER`);
	// The cursor starts at the horizon, which a transaction still open elsewhere would hold down.
	await awaitHorizon(db);
});

describe('audit_batch is append-only and monotonic', () => {
	it('rejects a batch whose prev cursor does not match the head', async () => {
		await db.insert(auditBatch).values(batchRow({ prev: [0n, 0n], cursor: [10n, 5n] }));

		expect(
			await rejectionCause(
				db.insert(auditBatch).values(batchRow({ prev: [0n, 0n], cursor: [20n, 1n] }))
			)
		).toMatch(/cursor chain broken/);
	});

	it('rejects a batch whose cursor does not advance', async () => {
		await db.insert(auditBatch).values(batchRow({ prev: [0n, 0n], cursor: [10n, 5n] }));

		expect(
			await rejectionCause(
				db.insert(auditBatch).values(batchRow({ prev: [10n, 5n], cursor: [10n, 5n] }))
			)
		).toMatch(/cursor must advance/);
	});

	it('accepts a forward re-seed after a restore', async () => {
		await db.insert(auditBatch).values(batchRow({ prev: [0n, 0n], cursor: [10n, 5n] }));

		await db
			.insert(auditBatch)
			.values(batchRow({ prev: [10n, 5n], cursor: [99_999n, 0n], rowCount: 0 }));

		const [head] = await db
			.select({ xmin: auditBatch.cursorXmin })
			.from(auditBatch)
			.orderBy(desc(auditBatch.cursorXmin), desc(auditBatch.cursorSeq))
			.limit(1);
		expect(head!.xmin).toBe(99_999n);
	});

	it('refuses UPDATE and DELETE', async () => {
		const [row] = await db
			.insert(auditBatch)
			.values(batchRow({ prev: [0n, 0n], cursor: [10n, 5n] }))
			.returning({ id: auditBatch.id });

		expect(
			await rejectionCause(
				db.update(auditBatch).set({ rowCount: 99 }).where(eq(auditBatch.id, row!.id))
			)
		).toMatch(/append-only/);
		expect(await rejectionCause(db.delete(auditBatch).where(eq(auditBatch.id, row!.id)))).toMatch(
			/append-only/
		);
	});

	it('refuses TRUNCATE', async () => {
		await db.insert(auditBatch).values(batchRow({ prev: [0n, 0n], cursor: [10n, 5n] }));

		expect(await rejectionCause(db.execute(sql`TRUNCATE TABLE audit_batch CASCADE`))).toMatch(
			/audit_batch is append-only: the table cannot be truncated/
		);
	});

	it('refuses TRUNCATE on audit_batch_shipment', async () => {
		const [row] = await db
			.insert(auditBatch)
			.values(batchRow({ prev: [0n, 0n], cursor: [10n, 5n] }))
			.returning({ id: auditBatch.id });
		await db.insert(auditBatchShipment).values({ batchId: row!.id, sink: 's3' });

		expect(await rejectionCause(db.execute(sql`TRUNCATE TABLE audit_batch_shipment`))).toMatch(
			/audit_batch_shipment is append-only: the table cannot be truncated/
		);
	});

	it('rejects an unknown sink value', async () => {
		const [row] = await db
			.insert(auditBatch)
			.values(batchRow({ prev: [0n, 0n], cursor: [10n, 5n] }))
			.returning({ id: auditBatch.id });

		expect(
			await rejectionCause(
				db.insert(auditBatchShipment).values({ batchId: row!.id, sink: 'bogus' })
			)
		).toMatch(/audit_batch_shipment_sink_check/);
	});
});

async function seqOf(subjectId: string): Promise<string> {
	const [row] = await db
		.select({ seq: auditEvent.seq })
		.from(auditEvent)
		.where(eq(auditEvent.subjectId, subjectId))
		.limit(1);
	if (!row) throw new Error(`no event for ${subjectId}`);
	return String(row.seq);
}

describe('buildBatch', () => {
	const options = { batchRows: 1000, maxAgeMs: 15 * 60_000, maxBytes: 8 * 1024 * 1024 };

	it('returns null when the window is empty', async () => {
		await seedCursorAtHorizon(db);
		await awaitHorizon(db);
		expect(await buildBatch(db, options)).toBeNull();
	});

	it('builds nothing until the window fills or ages', async () => {
		await seedCursorAtHorizon(db);
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.one' });

		await awaitHorizon(db);
		expect(await buildBatch(db, { ...options, maxAgeMs: 60 * 60_000 })).toBeNull();
	});

	it('builds when the row limit is reached', async () => {
		await seedCursorAtHorizon(db);
		for (let i = 0; i < 3; i++) {
			await recordEvent(db, { actor: { type: 'system', id: null }, action: `test.${i}` });
		}

		await awaitHorizon(db);
		const batch = await buildBatch(db, { ...options, batchRows: 3, maxAgeMs: 60 * 60_000 });
		expect(batch?.manifest.row_count).toBe(3);
	});

	it('builds when the oldest unbatched row is older than maxAge', async () => {
		await seedCursorAtHorizon(db);
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.aged' });

		await awaitHorizon(db);
		const batch = await buildBatch(db, { ...options, maxAgeMs: 0 });
		expect(batch?.manifest.row_count).toBe(1);
	});

	it('batches one transaction across a power of ten in seq without skipping', async () => {
		// `seq` is projected as text: an unqualified ORDER BY sorts '1000' before '990'.
		await seedCursorAtHorizon(db);
		const marker = `boundary-${crypto.randomUUID()}`;
		const written = await writeAcrossDigitBoundary(db, marker);
		await awaitHorizon(db);

		const batched: string[] = [];
		for (let round = 0; round < 10; round++) {
			const batch = await buildBatch(db, { ...options, batchRows: 7, maxAgeMs: 0 });
			if (!batch) break;
			for (const line of new TextDecoder().decode(batch.body).split('\n').filter(Boolean)) {
				const row = JSON.parse(line) as { seq: number; action: string };
				if (row.action === marker) batched.push(String(row.seq));
			}
		}

		expect(batched).toEqual(written);
	});

	it('advances the cursor to the last row of the window, not max(seq)', async () => {
		await seedCursorAtHorizon(db);
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.a' });
		await awaitHorizon(db);
		const batch = await buildBatch(db, { ...options, maxAgeMs: 0 });

		const [head] = await db
			.select({ xmin: auditBatch.cursorXmin, seq: auditBatch.cursorSeq })
			.from(auditBatch)
			.orderBy(desc(auditBatch.cursorXmin), desc(auditBatch.cursorSeq))
			.limit(1);

		expect(String(head!.seq)).toBe(batch!.manifest.cursor.seq);
	});

	it('does not re-read a row the previous batch consumed', async () => {
		await seedCursorAtHorizon(db);
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.first' });
		await awaitHorizon(db);
		await buildBatch(db, { ...options, maxAgeMs: 0 });

		await awaitHorizon(db);
		expect(await buildBatch(db, { ...options, maxAgeMs: 0 })).toBeNull();
	});

	it('caps the batch by bytes when rows are large', async () => {
		await seedCursorAtHorizon(db);
		for (let i = 0; i < 5; i++) {
			await recordEvent(db, {
				actor: { type: 'system', id: null },
				action: `test.big.${i}`,
				meta: { pad: 'x'.repeat(2000) }
			});
		}

		await awaitHorizon(db);
		const batch = await buildBatch(db, { ...options, maxAgeMs: 0, maxBytes: 4000 });
		expect(batch!.manifest.row_count).toBeLessThan(5);
		expect(batch!.manifest.byte_count).toBeLessThanOrEqual(4000);
	});

	it('declares every column of audit_event', async () => {
		const rows = (await db.execute(sql`
			SELECT column_name FROM information_schema.columns
			WHERE table_name = 'audit_event'
		`)) as unknown as { column_name: string }[];

		// If this fails, add the column to AUDIT_COLUMNS and bump SERIALIZATION_VERSION.
		expect(new Set(rows.map((r) => r.column_name))).toEqual(new Set(AUDIT_COLUMNS));
	});
});

describe('buildBatch keyset', () => {
	const options = { batchRows: 1000, maxAgeMs: 0, maxBytes: 8 * 1024 * 1024 };

	// seq is taken at INSERT but visible at COMMIT, so a scan on seq alone would pass an open row for good.
	it('does not build a batch for a row whose transaction is still open, and includes it once committed', async () => {
		await seedCursorAtHorizon(db);
		const slowSubject = crypto.randomUUID();
		const fastSubject = crypto.randomUUID();

		const slow = createDb(url);
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => (release = resolve));

		const written = Promise.withResolvers<void>();
		const held = slow.db.transaction(async (tx) => {
			await recordEvent(tx, {
				action: 'test.slow',
				actor: { type: 'system', id: null },
				subjectType: 'test',
				subjectId: slowSubject
			});
			written.resolve();
			await gate;
		});

		// Raced with the transaction, so an error inside it fails here.
		await Promise.race([written.promise, held]);
		await recordEvent(db, {
			action: 'test.fast',
			actor: { type: 'system', id: null },
			subjectType: 'test',
			subjectId: fastSubject
		});

		const fastSeq = await seqOf(fastSubject);

		// The committed row's transaction started after the open one, so it is above the horizon.
		expect(await buildBatch(db, options)).toBeNull();

		release();
		await held;
		await slow.close();

		const slowSeq = await seqOf(slowSubject);
		expect(BigInt(slowSeq)).toBeLessThan(BigInt(fastSeq));

		await awaitHorizon(db);
		const batch = await buildBatch(db, options);
		expect(batch?.manifest.row_count).toBe(2);
		expect(batch?.manifest.min_seq).toBe(slowSeq);
		expect(batch?.manifest.max_seq).toBe(fastSeq);
	});

	// A transaction's xid is assigned at its first write and its seq later, so a committed row above the
	// horizon can hold a lower seq than one already scanned: hence a keyset on (xmin, seq).
	it('delivers a committed row whose xid is above the horizon but whose seq is below a scanned row', async () => {
		await seedCursorAtHorizon(db);
		const earlySubject = crypto.randomUUID();
		const fastSubject = crypto.randomUUID();

		// T_early: an xid before T_slow's, committing after T_fast.
		const early = createDb(url);
		let releaseEarly: () => void = () => {};
		const earlyGate = new Promise<void>((resolve) => (releaseEarly = resolve));

		// T_slow: holds the horizon down and writes nothing.
		const slow = createDb(url);
		let releaseSlow: () => void = () => {};
		const slowGate = new Promise<void>((resolve) => (releaseSlow = resolve));

		const earlyHasXid = Promise.withResolvers<void>();
		const heldEarly = early.db.transaction(async (tx) => {
			// Assigns the xid now, so it is low while the seq will be high.
			await tx.execute(sql`SELECT txid_current()`);
			earlyHasXid.resolve();
			await earlyGate;
			await recordEvent(tx, {
				action: 'test.early',
				actor: { type: 'system', id: null },
				subjectType: 'test',
				subjectId: earlySubject
			});
		});

		await Promise.race([earlyHasXid.promise, heldEarly]);

		const slowHasXid = Promise.withResolvers<void>();
		const heldSlow = slow.db.transaction(async (tx) => {
			await tx.execute(sql`SELECT txid_current()`);
			slowHasXid.resolve();
			await slowGate;
		});

		await Promise.race([slowHasXid.promise, heldSlow]);

		// T_fast: a later xid and a lower seq, committing now.
		await recordEvent(db, {
			action: 'test.fast',
			actor: { type: 'system', id: null },
			subjectType: 'test',
			subjectId: fastSubject
		});

		releaseEarly();
		await heldEarly;
		await early.close();

		const fastSeq = await seqOf(fastSubject);
		const earlySeq = await seqOf(earlySubject);
		// Without this interleaving the test proves nothing.
		expect(BigInt(fastSeq)).toBeLessThan(BigInt(earlySeq));

		const batch1 = await buildBatch(db, options);
		expect(batch1?.manifest.row_count).toBe(1);
		expect(batch1?.manifest.max_seq).toBe(earlySeq);

		releaseSlow();
		await heldSlow;
		await slow.close();

		await awaitHorizon(db);
		const batch2 = await buildBatch(db, options);
		expect(batch2?.manifest.row_count).toBe(1);
		expect(batch2?.manifest.min_seq).toBe(fastSeq);
	});
});
