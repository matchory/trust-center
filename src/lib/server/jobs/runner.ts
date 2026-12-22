import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { recordJobTick, withSpan } from '../telemetry';
import type { Db } from '../db';

export function lockKey(name: string): bigint {
	const digest = createHash('sha256').update(name).digest();
	return digest.readBigInt64BE(0);
}

export interface JobResult {
	ran: boolean;
}

/** Transaction-scoped, so a throwing job cannot leak the lock. */
export async function runJob(db: Db, name: string, fn: () => Promise<void>): Promise<JobResult> {
	const key = lockKey(name);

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
			// No `job.lock_acquired`: the lock query itself may have thrown, so the state is unknown.
			recordJobTick({ name, outcome: 'error', seconds: (performance.now() - started) / 1000 });
			throw cause;
		}
	});
}
