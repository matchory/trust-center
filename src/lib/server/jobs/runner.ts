import { createHash } from 'node:crypto';
import postgres from 'postgres';
import { getConfig } from '../config';
import { logNotice } from '../db';
import { recordJobTick, withSpan } from '../telemetry';

export function lockKey(name: string): bigint {
	const digest = createHash('sha256').update(name).digest();
	return digest.readBigInt64BE(0);
}

export interface JobResult {
	ran: boolean;
}

/**
 * Every job's lock is held on this one connection. From the pool the job bodies use, the locks
 * could take every connection and each body would wait for one forever. Never idled out or recycled:
 * closing it releases every lock while the jobs run on.
 */
export interface JobLocks {
	sql: postgres.Sql;
	/** Postgres grants a session a lock it already holds, so this keeps two ticks of one job apart. */
	held: Set<bigint>;
}

export function createJobLocks(url: string): JobLocks {
	return {
		sql: postgres(url, { max: 1, idle_timeout: null, max_lifetime: null, onnotice: logNotice }),
		held: new Set()
	};
}

/** On `globalThis`: the dev server re-evaluates this module, and each time would leak a connection. */
const LOCKS = Symbol.for('trust-center.jobs.locks');
const holder = globalThis as typeof globalThis & { [LOCKS]?: JobLocks };

export function getJobLocks(): JobLocks {
	return (holder[LOCKS] ??= createJobLocks(getConfig().databaseUrl));
}

/** For a test that ran jobs through `getJobLocks()`; the server never closes it. */
export async function closeJobLocks(): Promise<void> {
	await holder[LOCKS]?.sql.end();
	delete holder[LOCKS];
}

/** `{ ran: false }` at once when another holder has the lock: a tick is skipped, not queued. */
export async function runJob(
	locks: JobLocks,
	name: string,
	fn: () => Promise<void>
): Promise<JobResult> {
	const key = lockKey(name);

	return withSpan(`job ${name}`, { 'job.name': name }, async (span) => {
		const started = performance.now();

		try {
			const result = await locked(locks, key, fn);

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

async function locked(locks: JobLocks, key: bigint, fn: () => Promise<void>): Promise<JobResult> {
	if (locks.held.has(key)) return { ran: false };
	locks.held.add(key);

	try {
		const [row] = await locks.sql<{ locked: boolean }[]>`
			SELECT pg_try_advisory_lock(${key.toString()}::bigint) AS locked
		`;
		if (!row?.locked) return { ran: false };

		try {
			await fn();
			return { ran: true };
		} finally {
			await locks.sql`SELECT pg_advisory_unlock(${key.toString()}::bigint)`;
		}
	} finally {
		locks.held.delete(key);
	}
}
