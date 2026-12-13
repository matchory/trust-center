import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordEvent } from '../../src/lib/server/audit';
import { createDb } from '../../src/lib/server/db';
import { auditBatch, auditBatchShipment } from '../../src/lib/server/db/schema';
import { batchRow, insertBatch, seedCursorAtHorizon } from '../helpers/auditsink';
import type { Db } from '../../src/lib/server/db';

/**
 * `auditSinkStatus` reads `getConfig()` to decide which sinks are configured,
 * and the integration suite runs with no application environment — the same
 * reason `egress-switch.test.ts` mocks it rather than building one.
 */
const s3Configured = vi.fn(() => true);
const syslogConfigured = vi.fn(() => false);

vi.mock('../../src/lib/server/config', () => ({
	getConfig: () => ({
		baseUrl: 'https://trust.example.com',
		auditSink: {
			enabled: true,
			s3: s3Configured()
				? {
						bucket: 'audit',
						region: 'eu-central-1',
						// Nothing is listening: the probe must degrade to `unknown`
						// rather than making a page render wait on a dead host.
						endpoint: 'http://127.0.0.1:1',
						accessKeyId: 'k',
						secretAccessKey: 's'
					}
				: undefined,
			syslog: syslogConfigured()
				? {
						host: 'siem.example.com',
						port: 6514,
						tls: true,
						facility: 'local0',
						maxMessageBytes: 8192
					}
				: undefined
		}
	})
}));

const { auditSinkBacklog, auditSinkStatus, resetAuditSinkStatusCache, BACKLOG_THRESHOLD_MS } =
	await import('../../src/lib/server/auditsink/status');
const { readCursor } = await import('../../src/lib/server/auditsink/reader');
const { resetObjectLockProbes } = await import('../../src/lib/server/auditsink/s3');

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL ?? '';
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

beforeEach(async () => {
	// Both tables refuse DELETE and TRUNCATE by design (spec §2.1), so the
	// fixture reset crosses the trigger explicitly, as the sibling suites do.
	await db.execute(sql`ALTER TABLE audit_batch DISABLE TRIGGER USER`);
	await db.execute(sql`ALTER TABLE audit_batch_shipment DISABLE TRIGGER USER`);
	await db.execute(sql`TRUNCATE TABLE audit_batch_shipment, audit_batch`);
	await db.execute(sql`ALTER TABLE audit_batch_shipment ENABLE TRIGGER USER`);
	await db.execute(sql`ALTER TABLE audit_batch ENABLE TRIGGER USER`);

	s3Configured.mockReturnValue(true);
	syslogConfigured.mockReturnValue(false);
	resetObjectLockProbes();
	// The nav badge's answer is memoised per process, so a file that moves the
	// fixtures between cases has to forget it — the same reason the object-lock
	// probes are cleared above. Nothing else here is cached: the coverage
	// figures are read fresh on every call.
	resetAuditSinkStatusCache();
	vi.clearAllMocks();
});

describe('auditSinkStatus', () => {
	/** The ledger's own head, read the way the panel reads it. */
	async function ledgerHead(): Promise<bigint> {
		// `::text` in the projection: `db.execute` applies no type parsers, so an
		// `int8` arrives as a string either way — reading it as text is what says
		// so at the call site.
		const rows = (await db.execute(
			sql`SELECT coalesce(max(seq), 0)::text AS seq FROM audit_event`
		)) as unknown as { seq: string }[];

		return BigInt(rows[0]!.seq);
	}

	async function shipToS3(batchId: string): Promise<void> {
		await db
			.insert(auditBatchShipment)
			.values({ batchId, sink: 's3', shippedAt: new Date(), digest: 'x'.repeat(64) });
	}

	/**
	 * A batch chained onto the cursor head that records the ledger's current
	 * head as the highest sequence it covers — the boundary the tail counts
	 * from. `batchRow`'s fixture `max_seq` is 1, which on a ledger this suite
	 * can never empty is far below the head.
	 */
	async function batchCoveringHead(): Promise<{ id: string; createdAt: Date }> {
		const [head, cursor] = await Promise.all([ledgerHead(), readCursor(db)]);
		const [row] = await db
			.insert(auditBatch)
			.values({
				...batchRow({ prev: [cursor.xmin, cursor.seq], cursor: [cursor.xmin, cursor.seq + 1n] }),
				minSeq: head,
				maxSeq: head
			})
			.returning({ id: auditBatch.id, createdAt: auditBatch.createdAt });

		return row!;
	}

	it('reports coverage as a comparison, not a keyset re-scan', async () => {
		// Spec §10: "rows not yet batched" from the keyset would be an
		// unindexable sequential scan per render, and would read zero in exactly
		// the two cases that matter — a forged cursor, and a period when the
		// sink was off.
		await seedCursorAtHorizon(db);
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.coverage' });

		const status = await auditSinkStatus(db);

		// The forged cursor covers every event, but it recorded no batch
		// boundary, so the panel says the whole log is outstanding rather than
		// that nothing is waiting.
		expect(status.coverage.unshippedTail).toBeNull();
	});

	it('counts the tail above the last batched sequence exactly', async () => {
		// The figure the panel renders instead of the ledger's height (§10, and
		// backlog AUDIT-COUNT): events recorded above the highest sequence any
		// batch covers. Exact rather than a delta, and it can be: the boundary is
		// placed at the head, so what is above it is only what this case wrote —
		// which is the one way to pin an exact figure against a table that
		// forbids DELETE.
		await batchCoveringHead();

		for (let index = 0; index < 3; index++) {
			await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.tail' });
		}

		expect((await auditSinkStatus(db)).coverage.unshippedTail).toBe(3);
	});

	it('equals what is unshipped once a batch has gone out', async () => {
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.tail.shipped' });
		const batch = await batchCoveringHead();
		await db
			.insert(auditBatchShipment)
			.values({ batchId: batch.id, sink: 's3', shippedAt: new Date(), digest: 'x'.repeat(64) });

		for (let index = 0; index < 4; index++) {
			await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.tail.after' });
		}

		const status = await auditSinkStatus(db);

		expect(status.coverage.unshippedTail).toBe(4);
		expect(status.sinks.find((sink) => sink.name === 's3')!.pending).toBe(0);
	});

	it('counts from the batch boundary and not from the shipment', async () => {
		// A batch cut but not yet shipped takes its rows out of the tail, and the
		// per-sink pending count is what shows them still waiting. One number
		// cannot carry both: it would report a reader that has stopped and a sink
		// that has stopped as the same fault, and they have different remedies.
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.tail.pending' });
		await batchCoveringHead();

		const status = await auditSinkStatus(db);

		expect(status.coverage.unshippedTail).toBe(0);
		expect(status.sinks.find((sink) => sink.name === 's3')!.pending).toBe(1);
	});

	it('reports no tail at all while no batch covers any event', async () => {
		// The default deployment: `AUDIT_SINK_ENABLED` is false, so no batch is
		// ever cut and there is no boundary to count from. Null rather than the
		// whole ledger — "everything is outstanding" is true, but it costs the
		// unbounded count this figure exists to retire and reads as an alarm on a
		// deployment that never asked for a sink (§10).
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.tail.nosink' });

		const status = await auditSinkStatus(db);

		expect(status.coverage.unshippedTail).toBeNull();
	});

	it('counts a batch nobody has claimed yet as pending', async () => {
		// The failure this guards: counting shipment rows would report a growing
		// backlog as zero, because an unclaimed batch has no shipment row.
		await seedCursorAtHorizon(db);
		await insertBatch(db);

		const s3 = (await auditSinkStatus(db)).sinks.find((sink) => sink.name === 's3')!;

		expect(s3.pending).toBe(1);
		expect(s3.oldestPendingAt).toBeInstanceOf(Date);
	});

	it('stops counting a batch once it has shipped', async () => {
		await seedCursorAtHorizon(db);
		const batch = await insertBatch(db);
		await db
			.insert(auditBatchShipment)
			.values({ batchId: batch.id, sink: 's3', shippedAt: new Date(), digest: 'x'.repeat(64) });

		const s3 = (await auditSinkStatus(db)).sinks.find((sink) => sink.name === 's3')!;

		expect(s3.pending).toBe(0);
		expect(s3.oldestPendingAt).toBeNull();
		expect(s3.lastShippedAt).toBeInstanceOf(Date);
	});

	it('reports how far each sink has received the log, by the time its batches were queued', async () => {
		// The panel says "everything queued up to {time} is archived", which is a
		// claim about what a sink holds: a batch merely cut, or claimed and not
		// yet shipped, must not move it. Two batches, only the first shipped to s3.
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.through.first' });
		const first = await batchCoveringHead();
		await shipToS3(first.id);

		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.through.second' });
		await batchCoveringHead();

		const sinks = (await auditSinkStatus(db)).sinks;

		expect(sinks.find((sink) => sink.name === 's3')!.shippedThroughAt).toEqual(first.createdAt);
		expect(sinks.find((sink) => sink.name === 'syslog')!.shippedThroughAt).toBeNull();
	});

	it('never claims past a batch the sink has not received, when batches ship out of order', async () => {
		// A failed batch backs off past the next one's retry, so a later batch can
		// ship first. The watermark must stop below the gap, not jump over it.
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.gap.first' });
		const first = await batchCoveringHead();
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.gap.second' });
		const second = await batchCoveringHead();
		await shipToS3(second.id);

		const s3 = async () =>
			(await auditSinkStatus(db)).sinks.find((sink) => sink.name === 's3')!.shippedThroughAt;

		expect(await s3()).toBeNull();

		await shipToS3(first.id);

		expect(await s3()).toEqual(second.createdAt);
	});

	it('never claims a batch queued in the same instant as one still pending', async () => {
		// One tick can cut several batches under one transaction's `now()`, so
		// two batches can share a queue time. Shipping one of them must not let
		// the sentence cover that instant while the other is still waiting.
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.tie' });
		const [shipped, waiting] = await db.transaction(async (tx) => {
			const cursor = await readCursor(tx);
			const head = await ledgerHead();

			return tx
				.insert(auditBatch)
				.values([
					{
						...batchRow({
							prev: [cursor.xmin, cursor.seq],
							cursor: [cursor.xmin, cursor.seq + 1n]
						}),
						minSeq: head,
						maxSeq: head
					},
					{
						...batchRow({
							prev: [cursor.xmin, cursor.seq + 1n],
							cursor: [cursor.xmin, cursor.seq + 2n]
						}),
						minSeq: head,
						maxSeq: head
					}
				])
				.returning({ id: auditBatch.id, createdAt: auditBatch.createdAt });
		});
		expect(shipped!.createdAt).toEqual(waiting!.createdAt);

		await shipToS3(shipped!.id);

		const s3 = (await auditSinkStatus(db)).sinks.find((sink) => sink.name === 's3')!;
		expect(s3.shippedThroughAt).toBeNull();
	});

	it('counts a shipped digest that disagrees with the batch as a mismatch', async () => {
		// §4.3: expected after a purge, not alarming — but it must be visible on
		// a deployment with no metrics collector, which is most of them.
		await seedCursorAtHorizon(db);
		const same = await insertBatch(db);
		const differs = await insertBatch(db);
		const [recorded] = await db
			.select({ digest: auditBatch.digest })
			.from(auditBatch)
			.where(eq(auditBatch.id, same.id));

		await db.insert(auditBatchShipment).values([
			{ batchId: same.id, sink: 's3', shippedAt: new Date(), digest: recorded!.digest },
			{ batchId: differs.id, sink: 's3', shippedAt: new Date(), digest: 'y'.repeat(64) }
		]);

		const s3 = (await auditSinkStatus(db)).sinks.find((sink) => sink.name === 's3')!;

		expect(s3.digestMismatches).toBe(1);
	});

	it('reports only an error a sink is still carrying', async () => {
		await seedCursorAtHorizon(db);
		const failing = await insertBatch(db);
		const recovered = await insertBatch(db);

		await db.insert(auditBatchShipment).values([
			{ batchId: failing.id, sink: 's3', lastError: 'network', attempts: 2 },
			{
				// Shipped despite an earlier failure: history, not a current fault.
				batchId: recovered.id,
				sink: 's3',
				lastError: null,
				shippedAt: new Date(),
				digest: 'z'.repeat(64)
			}
		]);

		const s3 = (await auditSinkStatus(db)).sinks.find((sink) => sink.name === 's3')!;

		expect(s3.lastError).toEqual({ reason: 'network', statusCode: null });
	});

	it('degrades the object-lock status to unknown when the bucket cannot be asked', async () => {
		const s3 = (await auditSinkStatus(db)).sinks.find((sink) => sink.name === 's3')!;

		expect(s3.objectLock).toBe('unknown');
	});

	it('reports a sink that is not configured, rather than hiding it', async () => {
		s3Configured.mockReturnValue(false);

		const status = await auditSinkStatus(db);

		expect(status.sinks.map((sink) => sink.name)).toContain('syslog');
		expect(status.sinks.find((sink) => sink.name === 's3')!.configured).toBe(false);
		expect(status.sinks.find((sink) => sink.name === 's3')!.objectLock).toBeNull();
	});

	it('reports syslog as configured, with no object-lock notion, alongside a healthy s3', async () => {
		syslogConfigured.mockReturnValue(true);

		const status = await auditSinkStatus(db);

		const syslog = status.sinks.find((sink) => sink.name === 'syslog')!;
		expect(syslog.configured).toBe(true);
		expect(syslog.objectLock).toBeNull();

		const s3 = status.sinks.find((sink) => sink.name === 's3')!;
		expect(s3.configured).toBe(true);
	});

	it('reports a fresh deployment as zero rather than throwing', async () => {
		const status = await auditSinkStatus(db);

		expect(status.coverage.unshippedTail).toBeNull();
		expect(status.coverage.lastBatchAt).toBeNull();
		expect(status.sinks.every((sink) => sink.pending === 0)).toBe(true);
	});
});

/**
 * The badge in the admin navigation, against the real query. Its memoisation
 * is pinned in `tests/unit/auditsink-status-cache.test.ts`, where the number
 * of queries can be counted; what this covers is the answer itself.
 */
describe('auditSinkBacklog', () => {
	/** A pending batch whose `created_at` is `ageMs` old, chained onto the head. */
	async function pendingBatchAged(ageMs: number): Promise<Date> {
		const head = await readCursor(db);
		const createdAt = new Date(Date.now() - ageMs);

		await db.insert(auditBatch).values({
			...batchRow({ prev: [head.xmin, head.seq], cursor: [head.xmin, head.seq + 1n] }),
			createdAt
		});

		return createdAt;
	}

	it('reports nothing while no batch is waiting', async () => {
		await seedCursorAtHorizon(db, { batched: true });

		expect(await auditSinkBacklog(db)).toBeNull();
	});

	it('reports the oldest waiting batch once it is past the threshold', async () => {
		await seedCursorAtHorizon(db, { batched: true });
		const stuckSince = await pendingBatchAged(BACKLOG_THRESHOLD_MS + 60_000);

		const backlog = await auditSinkBacklog(db);

		expect(backlog).not.toBeNull();
		// Within a second rather than to the millisecond: `min(created_at)` comes
		// back from `db.execute` as Postgres text, which the caller parses.
		expect(Math.abs(backlog!.oldestAt.getTime() - stuckSince.getTime())).toBeLessThan(1_000);
	});

	it('reports an event no batch has taken once it is past the threshold', async () => {
		// The batch job stopping: nothing is pending to any sink, and the log
		// grows behind the last cut. The clock moves rather than the event: an
		// old row would stay in the shared ledger for every later case.
		await seedCursorAtHorizon(db, { batched: true });
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.unqueued' });
		resetAuditSinkStatusCache();

		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			vi.setSystemTime(Date.now() + BACKLOG_THRESHOLD_MS + 60 * 60_000);
			expect(await auditSinkBacklog(db)).not.toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it('stays silent for a batch still inside the threshold', async () => {
		// §3.1 puts the latency budget at minutes to hours: the ordinary rhythm
		// of a working sink must never raise the badge.
		await seedCursorAtHorizon(db, { batched: true });
		await pendingBatchAged(BACKLOG_THRESHOLD_MS - 60_000);

		expect(await auditSinkBacklog(db)).toBeNull();
	});

	it('ignores a batch that has already shipped to every configured sink', async () => {
		await seedCursorAtHorizon(db, { batched: true });
		const head = await readCursor(db);
		const createdAt = new Date(Date.now() - BACKLOG_THRESHOLD_MS - 60_000);
		const [batch] = await db
			.insert(auditBatch)
			.values({
				...batchRow({ prev: [head.xmin, head.seq], cursor: [head.xmin, head.seq + 1n] }),
				createdAt
			})
			.returning({ id: auditBatch.id });

		await db
			.insert(auditBatchShipment)
			.values({ batchId: batch!.id, sink: 's3', shippedAt: new Date(), digest: 'x'.repeat(64) });

		expect(await auditSinkBacklog(db)).toBeNull();
	});
});
