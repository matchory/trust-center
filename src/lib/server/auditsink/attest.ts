import { desc, eq, gt, sql } from 'drizzle-orm';
import { auditBatch, setting } from '../db/schema';
import { readCursor } from './reader';
import type { Attestation } from './port';
import type { Db } from '../db';

const SETTING_KEY = 'auditsink.attested_at';

export async function lastAttestedAt(db: Db): Promise<Date | null> {
	const [row] = await db
		.select({ value: setting.value })
		.from(setting)
		.where(eq(setting.key, SETTING_KEY))
		.limit(1);

	if (!row) return null;

	const parsed = Date.parse(String(row.value));
	return Number.isNaN(parsed) ? null : new Date(parsed);
}

/** The sink writes no audit events; only regular attestations show that it was running. */
export async function attestationDue(db: Db, intervalMs: number): Promise<boolean> {
	const last = await lastAttestedAt(db);

	return last === null || Date.now() - last.getTime() >= intervalMs;
}

/** Only after `attest()` succeeded, with its own `at`, which is on the database clock. */
export async function markAttested(db: Db, at: Date): Promise<void> {
	await db
		.insert(setting)
		.values({ key: SETTING_KEY, value: at.toISOString() })
		.onConflictDoUpdate({
			target: setting.key,
			set: { value: at.toISOString(), updatedAt: new Date() }
		});
}

export async function buildAttestation(db: Db): Promise<Attestation> {
	const since = await lastAttestedAt(db);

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
			.orderBy(desc(auditBatch.cursorXmin), desc(auditBatch.cursorSeq))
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
		cursor: { xmin: String(cursor.xmin), seq: String(cursor.seq) },
		last_batch_id: head[0]?.id ?? null,
		batches_since: batches[0]!.since
	};
}
