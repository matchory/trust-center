import { randomUUID } from 'node:crypto';
import type { InferInsertModel } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import { recordEvent } from '../../src/lib/server/audit';
import { streamHead } from '../../src/lib/server/audit/stream';
import type { AuditSinkAdapter } from '../../src/lib/server/auditsink/port';
import { SinkError } from '../../src/lib/server/auditsink/port';
import { readCursor } from '../../src/lib/server/auditsink/reader';
import { auditBatch } from '../../src/lib/server/db/schema';
import type { SinkName } from '../../src/lib/server/db/schema';
import { upsertRequester } from '../../src/lib/server/identity/requester';
import type { Db } from '../../src/lib/server/db';
import type { StorageAdapter } from '../../src/lib/server/storage';

export function batchRow(input: {
	prev: [bigint, bigint];
	cursor: [bigint, bigint];
	rowCount?: number;
}): InferInsertModel<typeof auditBatch> {
	return {
		prevCursorXid: input.prev[0],
		prevCursorSeq: input.prev[1],
		cursorXid: input.cursor[0],
		cursorSeq: input.cursor[1],
		rowCount: input.rowCount ?? 1,
		minSeq: 1n,
		maxSeq: 1n,
		byteCount: 10,
		digest: 'x'.repeat(64)
	};
}

/**
 * Starts from "nothing pending", since audit_event cannot be deleted. `batched` also records the
 * head as a batch boundary; without it the unqueued check counts every event other files wrote.
 */
export async function seedCursorAtHorizon(
	db: Db,
	{ batched = false }: { batched?: boolean } = {}
): Promise<void> {
	const head = await streamHead(db);
	if (head.xid === 0n) return;

	const [maxSeq] = (await db.execute(
		sql`SELECT coalesce(max(seq), 0)::text AS seq FROM audit_event`
	)) as unknown as { seq: string }[];

	await db.insert(auditBatch).values({
		prevCursorXid: 0n,
		prevCursorSeq: 0n,
		cursorXid: head.xid,
		cursorSeq: head.seq,
		rowCount: 0,
		minSeq: 0n,
		maxSeq: batched ? BigInt(maxSeq!.seq) : 0n,
		byteCount: 0,
		digest: '0'.repeat(64)
	});
}

/** Chained from the current head: a trigger refuses a cursor that does not advance. */
export async function insertBatch(
	db: Db,
	input: { rowCount?: number } = {}
): Promise<{ id: string }> {
	const head = await readCursor(db);
	const next: [bigint, bigint] = [head.xid, head.seq + 1n];

	const [row] = await db
		.insert(auditBatch)
		.values(batchRow({ prev: [head.xid, head.seq], cursor: next, rowCount: input.rowCount }))
		.returning({ id: auditBatch.id });

	return { id: row!.id };
}

export function alwaysSucceeds(sink: SinkName): AuditSinkAdapter {
	return {
		name: sink,
		async ship(batch) {
			return `audit/${batch.id}.ndjson`;
		},
		async attest() {}
	};
}

export function alwaysFails(sink: SinkName): AuditSinkAdapter {
	return {
		name: sink,
		async ship(): Promise<string> {
			throw new SinkError('network');
		},
		async attest() {}
	};
}

export function failingAfter(n: number, sink: SinkName = 's3'): AuditSinkAdapter {
	let shipped = 0;

	return {
		name: sink,
		async ship(batch): Promise<string> {
			shipped++;
			if (shipped > n) throw new SinkError('network');

			return `audit/${batch.id}.ndjson`;
		},
		async attest() {}
	};
}

export const nullStorage: StorageAdapter = {
	async put(key) {
		return { key, size: 0, sha256: '' };
	},
	async stream() {
		throw new Error('nullStorage: no object is ever stored');
	},
	async stat() {
		return null;
	},
	async delete() {},
	async *list() {}
};

export async function seedRequesterWithAuditEvent(db: Db): Promise<{ requesterId: string }> {
	const requesterRow = await upsertRequester(db, {
		email: `auditsink-${randomUUID()}@example.test`,
		name: 'Audit Sink Fixture',
		company: 'Acme',
		locale: 'de'
	});

	await recordEvent(db, {
		action: 'test.auditsink',
		actor: { type: 'requester', id: requesterRow.id }
	});

	return { requesterId: requesterRow.id };
}
