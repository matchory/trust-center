import { randomUUID } from 'node:crypto';
import { desc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recordEvent } from '../../src/lib/server/audit';
import {
	attestationDue,
	buildAttestation,
	markAttested
} from '../../src/lib/server/auditsink/attest';
import { buildBatch } from '../../src/lib/server/auditsink/reader';
import { claimShipments, rebuildBatch, shipClaimed } from '../../src/lib/server/auditsink/ship';
import { buildManifest } from '../../src/lib/server/auditsink/serialize';
import { createDb } from '../../src/lib/server/db';
import {
	auditBatch,
	auditBatchShipment,
	auditEvent,
	setting,
	staffUser
} from '../../src/lib/server/db/schema';
import { purgeRequester } from '../../src/lib/server/purge';
import {
	alwaysFails,
	alwaysSucceeds,
	failingAfter,
	insertBatch,
	nullStorage,
	seedCursorAtHorizon,
	seedRequesterWithAuditEvent
} from '../helpers/auditsink';
import { awaitHorizon, holdHorizon } from '../helpers/horizon';
import type { AuditSinkAdapter, SinkBatch } from '../../src/lib/server/auditsink/port';
import type { Db } from '../../src/lib/server/db';

let db: Db;
let close: () => Promise<void>;
let staffUserId: string;

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL ?? '';
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));

	const [row] = await db
		.insert(staffUser)
		.values({
			oidcSub: `sub-${randomUUID()}`,
			email: `staff-${randomUUID()}@example.test`,
			name: 'Audit Sink Fixture',
			role: 'admin'
		})
		.returning({ id: staffUser.id });
	staffUserId = row!.id;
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

	// The mark outlives a case, and one below needs it absent.
	await db.execute(sql`DELETE FROM setting WHERE key = 'auditsink.attested_at.s3'`);
});

const linesOf = (batch: SinkBatch): Record<string, unknown>[] =>
	new TextDecoder()
		.decode(batch.body)
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line));

describe('claimShipments', () => {
	it('creates a row for every configured sink over every unshipped batch', async () => {
		await seedCursorAtHorizon(db);
		const batch = await insertBatch(db);

		const claimed = await claimShipments(db, ['s3'], 25);

		expect(claimed).toHaveLength(1);
		expect(claimed[0]!.batchId).toBe(batch.id);
	});

	it('gives a sink configured later the full history, catching up over successive calls', async () => {
		await seedCursorAtHorizon(db);
		await insertBatch(db);
		await insertBatch(db);
		await insertBatch(db);
		await claimShipments(db, ['s3'], 25);

		const first = await claimShipments(db, ['syslog'], 2);
		expect(first).toHaveLength(2);

		const second = await claimShipments(db, ['syslog'], 2);
		expect(second).toHaveLength(1);
	});

	it('does not re-claim within the stamp window', async () => {
		await seedCursorAtHorizon(db);
		await insertBatch(db);

		expect(await claimShipments(db, ['s3'], 25)).toHaveLength(1);
		expect(await claimShipments(db, ['s3'], 25)).toHaveLength(0);
	});

	it('bounds a large backlog by the claim limit', async () => {
		await seedCursorAtHorizon(db);
		for (let i = 0; i < 30; i++) await insertBatch(db);

		expect(await claimShipments(db, ['s3'], 25)).toHaveLength(25);
	});

	it('claims in cursor order', async () => {
		await seedCursorAtHorizon(db);
		const first = await insertBatch(db);
		const second = await insertBatch(db);

		const claimed = await claimShipments(db, ['s3'], 25);
		expect(claimed.map((c) => c.batchId)).toEqual([first.id, second.id]);
	});
});

describe('shipClaimed', () => {
	it('records the shipped digest and stops the sink at the first failure', async () => {
		await seedCursorAtHorizon(db);
		const first = await insertBatch(db);
		const second = await insertBatch(db);
		const claimed = await claimShipments(db, ['s3'], 25);

		const adapter = failingAfter(1);
		await shipClaimed(db, claimed, [adapter], new Map());

		const rows = await db.select().from(auditBatchShipment);
		const one = rows.find((r) => r.batchId === first.id)!;
		const two = rows.find((r) => r.batchId === second.id)!;

		expect(one.shippedAt).not.toBeNull();
		expect(one.digest).toHaveLength(64);
		expect(two.shippedAt).toBeNull();
		expect(two.attempts).toBe(1);
		expect(two.lastError).toBe('network');
	});

	it('records the object key the adapter reports, and null from one that reports none', async () => {
		await seedCursorAtHorizon(db);
		const batch = await insertBatch(db);
		const claimed = await claimShipments(db, ['s3', 'syslog'], 25);
		const keyless: AuditSinkAdapter = {
			name: 'syslog',
			async ship() {
				return null;
			},
			async attest() {}
		};

		await shipClaimed(db, claimed, [alwaysSucceeds('s3'), keyless], new Map());

		const rows = await db.select().from(auditBatchShipment);
		expect(rows.find((r) => r.sink === 's3')!.objectKey).toBe(`audit/${batch.id}.ndjson`);
		expect(rows.find((r) => r.sink === 'syslog')!.objectKey).toBeNull();
	});

	it("leaves one sink's shipments intact when another fails", async () => {
		await seedCursorAtHorizon(db);
		await insertBatch(db);
		const claimed = await claimShipments(db, ['s3', 'syslog'], 25);

		await shipClaimed(db, claimed, [alwaysFails('s3'), alwaysSucceeds('syslog')], new Map());

		const rows = await db.select().from(auditBatchShipment);
		expect(rows.find((r) => r.sink === 's3')!.shippedAt).toBeNull();
		expect(rows.find((r) => r.sink === 'syslog')!.shippedAt).not.toBeNull();
	});

	// The proxy's `select` always throws, so any rebuild fails; the healthy batch comes from `prebuilt`.
	it('catches a rebuildBatch failure through the same path as a ship failure, without losing a sibling shipment', async () => {
		await seedCursorAtHorizon(db);
		const healthy = await insertBatch(db);
		const broken = await insertBatch(db);
		const claimed = await claimShipments(db, ['s3'], 25);

		const digest = 'a'.repeat(64);
		const prebuilt = new Map([
			[
				healthy.id,
				{
					id: healthy.id,
					body: new Uint8Array(),
					digest,
					manifest: buildManifest({
						id: healthy.id,
						createdAt: new Date().toISOString(),
						prevCursor: { xid: 0n, seq: 0n },
						cursor: { xid: 1n, seq: 1n },
						rowCount: 0,
						minSeq: 0n,
						maxSeq: 0n,
						byteCount: 0,
						digest
					})
				}
			]
		]);

		const dbWithBrokenRebuild = new Proxy(db, {
			get(target, prop, receiver) {
				if (prop === 'select') {
					return () => {
						throw new Error('stubbed: select is unavailable');
					};
				}
				return Reflect.get(target, prop, receiver);
			}
		});

		await expect(
			shipClaimed(dbWithBrokenRebuild, claimed, [alwaysSucceeds('s3')], prebuilt)
		).resolves.toBeUndefined();

		const rows = await db.select().from(auditBatchShipment);
		const healthyRow = rows.find((r) => r.batchId === healthy.id)!;
		const brokenRow = rows.find((r) => r.batchId === broken.id)!;

		expect(healthyRow.shippedAt).not.toBeNull();

		expect(brokenRow.shippedAt).toBeNull();
		expect(brokenRow.attempts).toBe(1);
		expect(brokenRow.lastError).toBe('network');
		expect(brokenRow.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
	});

	it('backs off exponentially without ever giving up', async () => {
		await seedCursorAtHorizon(db);
		await insertBatch(db);

		for (let attempt = 1; attempt <= 3; attempt++) {
			const claimed = await claimShipments(db, ['s3'], 25);
			if (claimed.length > 0) await shipClaimed(db, claimed, [alwaysFails('s3')], new Map());
			await db
				.update(auditBatchShipment)
				.set({ nextAttemptAt: new Date(Date.now() - 1000) })
				.where(eq(auditBatchShipment.sink, 's3'));
		}

		const [row] = await db.select().from(auditBatchShipment);
		expect(row!.attempts).toBe(3);
		expect(row!.shippedAt).toBeNull();
	});
});

describe('rebuildBatch', () => {
	// A systematically wrong range would show here only: elsewhere a mismatch means an erasure.
	it('reproduces the same digest and row_count with no purge in between', async () => {
		await seedCursorAtHorizon(db);
		for (let i = 0; i < 3; i++) {
			await recordEvent(db, { actor: { type: 'system', id: null }, action: `test.rebuild.${i}` });
		}
		await awaitHorizon(db);
		const batch = await buildBatch(db, { batchRows: 1000, maxAgeMs: 0, maxBytes: 8e6 });

		const rebuilt = await rebuildBatch(db, batch!.id);

		expect(rebuilt.digest).toBe(batch!.digest);
		expect(rebuilt.manifest.row_count).toBe(batch!.manifest.row_count);
	});

	it('awaitHorizon waits out a transaction holding the horizon, so the row is batched', async () => {
		const holder = await holdHorizon(process.env.TEST_DATABASE_URL!);
		try {
			await seedCursorAtHorizon(db);
			await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.horizon' });
			setTimeout(() => void holder.release(), 200);

			await awaitHorizon(db);
			const batch = await buildBatch(db, { batchRows: 1000, maxAgeMs: 0, maxBytes: 8e6 });

			expect(batch?.manifest.row_count).toBe(1);
		} finally {
			await holder.release();
		}
	});

	it('awaitHorizon names the transaction holding the horizon when it gives up', async () => {
		const holder = await holdHorizon(process.env.TEST_DATABASE_URL!, 'horizon-holder-marker');
		try {
			await expect(awaitHorizon(db, 300)).rejects.toThrow(/horizon-holder-marker/);
		} finally {
			await holder.release();
		}
	});

	it('keeps a purged row in its range, cleared, and ships it again after what was cut before', async () => {
		await seedCursorAtHorizon(db);
		const { requesterId } = await seedRequesterWithAuditEvent(db);
		await awaitHorizon(db);
		const batch = await buildBatch(db, { batchRows: 1000, maxAgeMs: 0, maxBytes: 8e6 });
		const [original] = linesOf(batch!);
		expect(original).toMatchObject({ action: 'test.auditsink', actor_id: requesterId });

		await purgeRequester(db, {
			requesterId,
			staffUserId,
			ip: null,
			storage: nullStorage
		});

		const rebuilt = await rebuildBatch(db, batch!.id);
		expect(linesOf(rebuilt)).toEqual([{ ...original, actor_id: null }]);
		expect(rebuilt.digest).not.toBe(batch!.digest);

		await awaitHorizon(db);
		const next = await buildBatch(db, { batchRows: 1000, maxAgeMs: 0, maxBytes: 8e6 });
		expect(linesOf(next!)[0]).toEqual({ ...original, actor_id: null });
		expect(linesOf(next!).map((line) => line.action)).toEqual([
			'test.auditsink',
			'requester.purged'
		]);
	});

	it('ships an event again whose subject was all that led to the person', async () => {
		await seedCursorAtHorizon(db);
		const { requesterId } = await seedRequesterWithAuditEvent(db);
		await recordEvent(db, {
			action: 'requester.sign_in_requested',
			actor: { type: 'system', id: null },
			subjectType: 'requester',
			subjectId: requesterId
		});
		await awaitHorizon(db);
		const batch = await buildBatch(db, { batchRows: 1000, maxAgeMs: 0, maxBytes: 8e6 });
		const original = linesOf(batch!)[1]!;
		expect(original).toMatchObject({ subject_id: requesterId, actor_id: null, ip: null });

		await purgeRequester(db, { requesterId, staffUserId, ip: null, storage: nullStorage });

		await awaitHorizon(db);
		const next = await buildBatch(db, { batchRows: 1000, maxAgeMs: 0, maxBytes: 8e6 });
		expect(linesOf(next!)).toContainEqual({ ...original, subject_id: null });
		expect(new TextDecoder().decode(next!.body)).not.toContain(requesterId);
	});

	it('ships an event again only when a personal column was cleared', async () => {
		await seedCursorAtHorizon(db);
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.untouched' });
		await awaitHorizon(db);
		await buildBatch(db, { batchRows: 1000, maxAgeMs: 0, maxBytes: 8e6 });

		await db
			.update(auditEvent)
			.set({ ip: null, ua: null })
			.where(eq(auditEvent.action, 'test.untouched'));

		await awaitHorizon(db);
		expect(await buildBatch(db, { batchRows: 1000, maxAgeMs: 0, maxBytes: 8e6 })).toBeNull();
	});
});

describe('attestation', () => {
	it('reports the log height and the cursor together', async () => {
		await seedCursorAtHorizon(db);
		await recordEvent(db, { actor: { type: 'system', id: null }, action: 'test.attest' });

		const attestation = await buildAttestation(db, 's3');

		const [row] = (await db.execute(
			sql`SELECT count(*)::text AS c, coalesce(max(seq), 0)::text AS m FROM audit_event`
		)) as unknown as { c: string; m: string }[];

		const [head] = await db
			.select({ id: auditBatch.id, seq: auditBatch.cursorSeq })
			.from(auditBatch)
			.orderBy(desc(auditBatch.cursorXid), desc(auditBatch.cursorSeq))
			.limit(1);

		expect(attestation.event_count).toBe(row!.c);
		expect(attestation.max_seq).toBe(row!.m);
		expect(attestation.cursor.seq).toBe(String(head!.seq));
		expect(attestation.last_batch_id).toBe(head!.id);
		expect(attestation.batches_since).toBe(1);
	});

	it('names the cursor-order head as last_batch_id, not the lexicographic max id', async () => {
		await seedCursorAtHorizon(db);
		await insertBatch(db);
		await insertBatch(db);
		const last = await insertBatch(db);

		const attestation = await buildAttestation(db, 's3');

		expect(attestation.last_batch_id).toBe(last.id);
	});

	it('is due when none has been written within the interval', async () => {
		expect(await attestationDue(db, 's3', 24 * 60 * 60_000)).toBe(true);
	});

	it('is not due right after marking, for an interval comfortably longer than the elapsed time', async () => {
		await markAttested(db, 's3', new Date());
		expect(await attestationDue(db, 's3', 24 * 60 * 60_000)).toBe(false);
	});

	it('stores the mark so it reads back through the same query builder attestationDue uses', async () => {
		const at = new Date('2026-01-01T00:00:00.000Z');
		await markAttested(db, 's3', at);

		const [row] = await db
			.select({ value: setting.value })
			.from(setting)
			.where(eq(setting.key, 'auditsink.attested_at.s3'))
			.limit(1);

		expect(new Date(String(row!.value)).getTime()).toBe(at.getTime());
	});

	it('updates the existing row on a second mark rather than inserting a duplicate', async () => {
		await markAttested(db, 's3', new Date('2026-01-01T00:00:00.000Z'));
		await markAttested(db, 's3', new Date('2026-01-02T00:00:00.000Z'));

		const rows = await db
			.select({ value: setting.value })
			.from(setting)
			.where(eq(setting.key, 'auditsink.attested_at.s3'));

		expect(rows).toHaveLength(1);
		expect(new Date(String(rows[0]!.value)).getTime()).toBe(
			new Date('2026-01-02T00:00:00.000Z').getTime()
		);
	});

	it('is due again once the interval has elapsed since the mark', async () => {
		await markAttested(db, 's3', new Date());
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(await attestationDue(db, 's3', 1)).toBe(true);
	});
});
