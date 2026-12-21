import { createHash } from 'node:crypto';
import postgres from 'postgres';
import { getConfig } from '../config';
import { logNotice } from '../db';
import { recordJobTick, withSpan } from '../telemetry';

/**
 * Postgres advisory locks are keyed by bigint, so the job name is hashed into
 * one. Exported for an operation that serialises itself the same way, under a
 * name no job has.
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
 * The connection every job's lock is held on, apart from the pool the job
 * bodies use. A lock that took its connection from that pool left the body
 * waiting for one: with every job's first tick in the same minute, the locks
 * held the whole pool, each body waited for a connection only a finished body
 * could return, and nothing ever finished.
 *
 * One connection serves every job, which is why the lock is session-level and
 * not a transaction's: a transaction would hold this connection for the whole
 * tick and run the jobs one at a time. Postgres grants a session a lock it
 * already holds, so `held` is what keeps two ticks of one job in this process
 * apart; the lock is what keeps replicas apart.
 *
 * Never idled out or recycled, as postgres-js's own `LISTEN` connection is not:
 * closing it releases every lock while the jobs holding them run on.
 */
export interface JobLocks {
	sql: postgres.Sql;
	held: Set<bigint>;
}

export function createJobLocks(url: string): JobLocks {
	return {
		sql: postgres(url, { max: 1, idle_timeout: null, max_lifetime: null, onnotice: logNotice }),
		held: new Set()
	};
}

let shared: JobLocks | undefined;

/** Created on first use, like `getDb()`, so importing this module opens nothing. */
export function getJobLocks(): JobLocks {
	return (shared ??= createJobLocks(getConfig().databaseUrl));
}

/** For a test that ran jobs through `getJobLocks()`; the server never closes it. */
export async function closeJobLocks(): Promise<void> {
	await shared?.sql.end();
	shared = undefined;
}

/**
 * Runs `fn` under a cluster-wide advisory lock named by `name`, so more than
 * one replica is safe: without it, two tickers would both send the same expiry
 * reminder. Returns `{ran: false}` when another holder has it, at once rather
 * than queueing: a tick that overlaps another should skip this round, not pile
 * up behind it.
 *
 * The lock is released in `finally`, so a throwing job cannot keep it. Should
 * the lock's connection drop instead, Postgres releases it with the session and
 * the job runs on unlocked to its end, as it would have when the lock was a
 * transaction's on a connection other than the job's.
 */
export async function runJob(
	locks: JobLocks,
	name: string,
	fn: () => Promise<void>
): Promise<JobResult> {
	const key = lockKey(name);

	// One span per tick, around the lock rather than inside it, so the span
	// covers the lock acquisition too — a tick that spends its time waiting on
	// the lock looks identical to a slow job without it.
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
			// No `job.lock_acquired` here, deliberately: the throw can come from the
			// lock query itself, so on this path the lock state is genuinely
			// unknown and any value would be a guess recorded as a fact.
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
