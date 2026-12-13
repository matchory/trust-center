import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { recordJobTick, withSpan } from '../telemetry';
import type { Db } from '../db';

/**
 * Postgres advisory locks are keyed by bigint, so the job name is hashed into
 * one. Exported for an operation that serialises itself the same way, under a
 * name no job has. `pg_try_advisory_xact_lock` returns immediately rather than queueing: a
 * second replica whose tick overlaps should skip this round, not pile up behind
 * it.
 */
export function lockKey(name: string): bigint {
	const digest = createHash('sha256').update(name).digest();
	// Signed 64-bit, which is what the advisory lock functions take.
	return digest.readBigInt64BE(0);
}

export interface JobResult {
	ran: boolean;
}

/**
 * Runs `fn` under a cluster-wide advisory lock named by `name`, so more than
 * one replica is safe: without it, two tickers would both send the same expiry
 * reminder. Returns `{ran: false}` when another holder has it.
 *
 * The transaction-scoped variant is deliberate — it releases on commit OR
 * rollback, so a throwing job cannot leak the lock and wedge that job forever.
 */
export async function runJob(db: Db, name: string, fn: () => Promise<void>): Promise<JobResult> {
	const key = lockKey(name);

	// One span per tick, around the transaction rather than inside it, so the
	// span covers the lock acquisition too — a tick that spends its time
	// waiting on the lock looks identical to a slow job without it.
	return withSpan(`job ${name}`, { 'job.name': name }, async (span) => {
		const started = performance.now();

		try {
			const result = await db.transaction(async (tx) => {
				const rows = (await tx.execute(
					sql`SELECT pg_try_advisory_xact_lock(${key}) AS locked`
				)) as unknown as { locked: boolean }[];

				if (!rows[0]?.locked) return { ran: false };

				await fn();
				return { ran: true };
			});

			span.setAttribute('job.lock_acquired', result.ran);
			recordJobTick({
				name,
				outcome: result.ran ? 'ok' : 'locked',
				seconds: (performance.now() - started) / 1000
			});

			return result;
		} catch (cause) {
			// No `job.lock_acquired` here, deliberately: the throw can come from the
			// lock query itself, so on this path the lock state is genuinely
			// unknown and any value would be a guess recorded as a fact.
			recordJobTick({ name, outcome: 'error', seconds: (performance.now() - started) / 1000 });
			throw cause;
		}
	});
}
