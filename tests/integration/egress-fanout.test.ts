import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { recordEvent } from '../../src/lib/server/audit';
import { auditEvent, eventDelivery, eventEndpoint } from '../../src/lib/server/db/schema';
import { fanOut } from '../../src/lib/server/egress/fanout';
import { createEndpoint } from '../helpers/egress';
import { awaitHorizon } from '../helpers/horizon';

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
	await db.delete(eventEndpoint);
	// An endpoint starts at the horizon; held down, it would pick up other files' events.
	await awaitHorizon(db);
});

async function deliveredSeqs(endpointId: string): Promise<string[]> {
	const rows = await db
		.select({ auditSeq: eventDelivery.auditSeq })
		.from(eventDelivery)
		.where(eq(eventDelivery.endpointId, endpointId))
		.orderBy(eventDelivery.auditSeq);
	return rows.map((row) => String(row.auditSeq));
}

async function seqOf(action: string, subjectId: string): Promise<string> {
	const [row] = await db
		.select({ seq: auditEvent.seq })
		.from(auditEvent)
		.where(eq(auditEvent.subjectId, subjectId))
		.limit(1);
	if (!row) throw new Error(`no ${action} event for ${subjectId}`);
	return String(row.seq);
}

describe('the visibility watermark', () => {
	// seq is taken at INSERT but visible at COMMIT, so a scan on seq alone would pass an open row for good.
	it('does not consume an event whose transaction is still open, and delivers it after the commit', async () => {
		const endpointId = await createEndpoint(db, ['access_request.*']);
		const slowSubject = crypto.randomUUID();
		const fastSubject = crypto.randomUUID();

		const slow = createDb(url);
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => (release = resolve));

		const written = Promise.withResolvers<void>();
		const held = slow.db.transaction(async (tx) => {
			await recordEvent(tx, {
				action: 'access_request.approved',
				actor: { type: 'system', id: null },
				subjectType: 'access_request',
				subjectId: slowSubject
			});
			written.resolve();
			await gate;
		});

		// Raced with the transaction, so an error inside it fails here.
		await Promise.race([written.promise, held]);
		await recordEvent(db, {
			action: 'access_request.pending',
			actor: { type: 'system', id: null },
			subjectType: 'access_request',
			subjectId: fastSubject
		});

		const fastSeq = await seqOf('access_request.pending', fastSubject);

		// The committed row's transaction started after the open one, so it is above the horizon.
		await db.transaction((tx) => fanOut(tx));
		expect(await deliveredSeqs(endpointId)).toEqual([]);

		release();
		await held;
		await slow.close();

		const slowSeq = await seqOf('access_request.approved', slowSubject);
		expect(BigInt(slowSeq)).toBeLessThan(BigInt(fastSeq));

		await awaitHorizon(db);
		await db.transaction((tx) => fanOut(tx));
		expect(await deliveredSeqs(endpointId)).toEqual([slowSeq, fastSeq]);
	});

	// A transaction's xid is assigned at its first write and its seq later, so a committed row above the
	// horizon can hold a lower seq than one already scanned: hence a keyset on (xid, seq).
	it('delivers a committed event whose xid is above the horizon but whose seq is below a scanned row', async () => {
		const endpointId = await createEndpoint(db, ['access_request.*']);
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
				action: 'access_request.approved',
				actor: { type: 'system', id: null },
				subjectType: 'access_request',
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
			action: 'access_request.pending',
			actor: { type: 'system', id: null },
			subjectType: 'access_request',
			subjectId: fastSubject
		});

		releaseEarly();
		await heldEarly;
		await early.close();

		const fastSeq = await seqOf('access_request.pending', fastSubject);
		const earlySeq = await seqOf('access_request.approved', earlySubject);
		// Without this interleaving the test proves nothing.
		expect(BigInt(fastSeq)).toBeLessThan(BigInt(earlySeq));

		await db.transaction((tx) => fanOut(tx));
		expect(await deliveredSeqs(endpointId)).toEqual([earlySeq]);

		releaseSlow();
		await heldSlow;
		await slow.close();

		await awaitHorizon(db);
		await db.transaction((tx) => fanOut(tx));
		expect(await deliveredSeqs(endpointId)).toEqual([fastSeq, earlySeq]);
	});
});

describe('fanOut', () => {
	it('inserts one delivery per matching event and respects the filter', async () => {
		const endpointId = await createEndpoint(db, ['access_request.approved']);
		const wanted = crypto.randomUUID();

		await recordEvent(db, {
			action: 'access_request.approved',
			actor: { type: 'system', id: null },
			subjectType: 'access_request',
			subjectId: wanted
		});
		await recordEvent(db, {
			action: 'document.downloaded',
			actor: { type: 'system', id: null },
			subjectType: 'document_file',
			subjectId: crypto.randomUUID()
		});

		await awaitHorizon(db);
		await db.transaction((tx) => fanOut(tx));

		expect(await deliveredSeqs(endpointId)).toEqual([
			await seqOf('access_request.approved', wanted)
		]);
	});

	it('advances the cursor past events it scanned but did not match', async () => {
		const endpointId = await createEndpoint(db, ['access_request.approved']);

		await recordEvent(db, {
			action: 'document.downloaded',
			actor: { type: 'system', id: null },
			subjectType: 'document_file',
			subjectId: crypto.randomUUID()
		});
		await awaitHorizon(db);
		await db.transaction((tx) => fanOut(tx));

		const [before] = await db
			.select({ xid: eventEndpoint.cursorXid, seq: eventEndpoint.cursorSeq })
			.from(eventEndpoint)
			.where(eq(eventEndpoint.id, endpointId));
		expect(before?.seq).toBeGreaterThan(0n);
	});

	it('receives nothing when the endpoint has no filter rows', async () => {
		const endpointId = await createEndpoint(db, []);
		await recordEvent(db, {
			action: 'access_request.approved',
			actor: { type: 'system', id: null },
			subjectType: 'access_request',
			subjectId: crypto.randomUUID()
		});

		await awaitHorizon(db);
		await db.transaction((tx) => fanOut(tx));

		expect(await deliveredSeqs(endpointId)).toEqual([]);
	});

	it('starts a new endpoint at the current horizon so its first tick delivers no history', async () => {
		await recordEvent(db, {
			action: 'access_request.approved',
			actor: { type: 'system', id: null },
			subjectType: 'access_request',
			subjectId: crypto.randomUUID()
		});
		// Below the horizon before the endpoint exists, so this tests the cursor and not timing.
		await db.execute(sql`SELECT txid_current()`);

		const endpointId = await createEndpoint(db, ['access_request.*']);
		await awaitHorizon(db);
		await db.transaction((tx) => fanOut(tx));

		expect(await deliveredSeqs(endpointId)).toEqual([]);
	});

	it('neither fans out nor advances the cursor for a disabled endpoint', async () => {
		const endpointId = await createEndpoint(db, ['access_request.*'], {
			enabled: false,
			disabledAt: new Date(),
			disabledReason: 'no success in 24 h'
		});
		const [before] = await db
			.select({ seq: eventEndpoint.cursorSeq })
			.from(eventEndpoint)
			.where(eq(eventEndpoint.id, endpointId));

		await recordEvent(db, {
			action: 'access_request.approved',
			actor: { type: 'system', id: null },
			subjectType: 'access_request',
			subjectId: crypto.randomUUID()
		});
		await awaitHorizon(db);
		await db.transaction((tx) => fanOut(tx));

		const [after] = await db
			.select({ seq: eventEndpoint.cursorSeq })
			.from(eventEndpoint)
			.where(eq(eventEndpoint.id, endpointId));

		expect(await deliveredSeqs(endpointId)).toEqual([]);
		expect(after?.seq).toBe(before?.seq);
	});

	it('is a no-op when replayed, so a crash between fan-out and the cursor update is safe', async () => {
		const endpointId = await createEndpoint(db, ['access_request.*']);
		await recordEvent(db, {
			action: 'access_request.approved',
			actor: { type: 'system', id: null },
			subjectType: 'access_request',
			subjectId: crypto.randomUUID()
		});

		// Back to where the tick found it, not to (1, 0), which would replay every other test's events.
		const [start] = await db
			.select({ xid: eventEndpoint.cursorXid, seq: eventEndpoint.cursorSeq })
			.from(eventEndpoint)
			.where(eq(eventEndpoint.id, endpointId));

		await awaitHorizon(db);
		await db.transaction(async (tx) => {
			await fanOut(tx);
			await tx.update(eventEndpoint).set({ cursorSeq: start!.seq, cursorXid: start!.xid });
		});
		await awaitHorizon(db);
		await db.transaction((tx) => fanOut(tx));

		expect(await deliveredSeqs(endpointId)).toHaveLength(1);
	});

	it('pauses fan-out for an endpoint whose pending depth is above the threshold', async () => {
		const endpointId = await createEndpoint(db, ['access_request.*']);

		await db.execute(sql`
			INSERT INTO event_delivery (endpoint_id, audit_seq, audit_id)
			SELECT ${endpointId}::uuid, -n, gen_random_uuid() FROM generate_series(1, 1001) AS s(n)
		`);

		await recordEvent(db, {
			action: 'access_request.approved',
			actor: { type: 'system', id: null },
			subjectType: 'access_request',
			subjectId: crypto.randomUUID()
		});
		await awaitHorizon(db);
		const result = await db.transaction((tx) => fanOut(tx));

		expect(result.paused).toEqual([endpointId]);
		expect(result.enqueued).toBe(0);

		await db.execute(sql`DELETE FROM event_delivery WHERE audit_seq < 0`);
		await awaitHorizon(db);
		const resumed = await db.transaction((tx) => fanOut(tx));
		expect(resumed.enqueued).toBe(1);
	});
});

describe('an erasure', () => {
	it('queues nothing again, however long ago the delivery was swept', async () => {
		const endpointId = await createEndpoint(db, ['document.*']);
		const actorId = crypto.randomUUID();
		await recordEvent(db, {
			action: 'document.downloaded',
			actor: { type: 'requester', id: actorId }
		});
		await awaitHorizon(db);
		expect((await db.transaction((tx) => fanOut(tx))).enqueued).toBe(1);
		await db.delete(eventDelivery).where(eq(eventDelivery.endpointId, endpointId));

		await db.update(auditEvent).set({ actorId: null }).where(eq(auditEvent.actorId, actorId));
		await awaitHorizon(db);

		expect((await db.transaction((tx) => fanOut(tx))).enqueued).toBe(0);
	});
});

describe('what enqueued counts', () => {
	it('reports zero for a replayed window whose rows are already enqueued', async () => {
		const endpointId = await createEndpoint(db, ['access_request.*']);
		const subjectId = crypto.randomUUID();
		await recordEvent(db, {
			action: 'access_request.approved',
			actor: { type: 'system', id: null },
			subjectType: 'access_request',
			subjectId
		});

		await awaitHorizon(db);
		const first = await db.transaction((tx) => fanOut(tx));
		expect(first.enqueued).toBe(1);

		// What a crash between the insert and the cursor update leaves.
		await db.update(eventEndpoint).set({ cursorSeq: 0n }).where(eq(eventEndpoint.id, endpointId));

		await awaitHorizon(db);
		const replay = await db.transaction((tx) => fanOut(tx));

		expect(replay.enqueued).toBe(0);
		expect(await deliveredSeqs(endpointId)).toHaveLength(1);
	});
});
