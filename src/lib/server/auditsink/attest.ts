import { desc, eq, gt, sql } from 'drizzle-orm';
import { auditBatch, setting } from '../db/schema';
import { readCursor } from './reader';
import { backoffMs } from './ship';
import type { Attestation } from './port';
import type { SinkName } from '../db/schema';
import type { Db } from '../db';

/** One per sink: a series with a gap says that this sink was not running. */
const settingKey = (sink: SinkName) => `auditsink.attested_at.${sink}`;
const retryKey = (sink: SinkName) => `auditsink.attest_retry.${sink}`;

interface AttestRetry {
	attempts: number;
	nextAttemptAt: string;
}

export async function lastAttestedAt(db: Db, sink: SinkName): Promise<Date | null> {
	const [row] = await db
		.select({ value: setting.value })
		.from(setting)
		.where(eq(setting.key, settingKey(sink)))
		.limit(1);

	if (!row) return null;

	const parsed = Date.parse(String(row.value));
	return Number.isNaN(parsed) ? null : new Date(parsed);
}

async function attestRetry(db: Db, sink: SinkName): Promise<AttestRetry | null> {
	const [row] = await db
		.select({ value: setting.value })
		.from(setting)
		.where(eq(setting.key, retryKey(sink)))
		.limit(1);

	return (row?.value as AttestRetry | undefined) ?? null;
}

/** The sink writes no audit events; only regular attestations show that it was running. */
export async function attestationDue(db: Db, sink: SinkName, intervalMs: number): Promise<boolean> {
	const [last, retry] = await Promise.all([lastAttestedAt(db, sink), attestRetry(db, sink)]);
	if (retry && Date.now() < Date.parse(retry.nextAttemptAt)) return false;

	return last === null || Date.now() - last.getTime() >= intervalMs;
}

async function store(db: Db, key: string, value: unknown): Promise<void> {
	await db
		.insert(setting)
		.values({ key, value })
		.onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
}

/** Only after this sink's `attest()` succeeded, with its own `at`, which is on the database clock. */
export async function markAttested(db: Db, sink: SinkName, at: Date): Promise<void> {
	await db.transaction(async (tx) => {
		await store(tx, settingKey(sink), at.toISOString());
		await tx.delete(setting).where(eq(setting.key, retryKey(sink)));
	});
}

/** Backed off like a shipment, as a receiver can take an attestation and still report a failure. */
export async function postponeAttestation(db: Db, sink: SinkName): Promise<void> {
	const attempts = ((await attestRetry(db, sink))?.attempts ?? 0) + 1;
	await store(db, retryKey(sink), {
		attempts,
		nextAttemptAt: new Date(Date.now() + backoffMs(attempts)).toISOString()
	} satisfies AttestRetry);
}

export async function buildAttestation(db: Db, sink: SinkName): Promise<Attestation> {
	const since = await lastAttestedAt(db, sink);

	const [cursor, height, head, batches] = await Promise.all([
		readCursor(db),
		// The database clock, as `batches_since` compares against `created_at`.
		db.execute(sql`
			SELECT now() AS at, count(*)::text AS event_count, coalesce(max(seq), 0)::text AS max_seq
			FROM audit_event
		`) as unknown as Promise<{ at: Date; event_count: string; max_seq: string }[]>,
		// The current head, so not limited to the window. Batch ids are random.
		db
			.select({ id: auditBatch.id })
			.from(auditBatch)
			.orderBy(desc(auditBatch.cursorXid), desc(auditBatch.cursorSeq))
			.limit(1),
		db
			.select({ since: sql<number>`count(*)::int` })
			.from(auditBatch)
			.where(since ? gt(auditBatch.createdAt, since) : undefined)
	]);

	return {
		// `db.execute` does not parse timestamps, so this may be a string.
		at: new Date(height[0]!.at).toISOString(),
		event_count: height[0]!.event_count,
		max_seq: height[0]!.max_seq,
		cursor: { xid: String(cursor.xid), seq: String(cursor.seq) },
		last_batch_id: head[0]?.id ?? null,
		batches_since: batches[0]!.since
	};
}
