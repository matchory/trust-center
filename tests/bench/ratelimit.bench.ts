import { cpus, totalmem } from 'node:os';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, it } from 'vitest';
import * as schema from '../../src/lib/server/db/schema';
import { consumeRateLimit, rateLimitKey } from '../../src/lib/server/ratelimit';
import type { Db } from '../../src/lib/server/db';

/**
 * What `consumeRateLimit` costs, measured rather than assumed — backlog item
 * `RATE-GUESS`. The published budget in the inbound API spec §3.6 was chosen
 * with no load test behind it; this is the load test, and §3.6 records what it
 * found.
 *
 * Not a test. It asserts nothing: every number here depends on the host, the
 * Docker runtime and the disk, so an assertion would be a flaky test on a CI
 * runner rather than a measurement. Run it by hand:
 *
 *   npx vitest run --config tests/bench/vitest.bench.config.ts
 *
 * Two questions, because they have different answers:
 *
 *  1. What does one call cost when nothing contends — the floor.
 *  2. What happens when many callers land on **one** key, which is the case
 *     that matters: the row is per key, one busy token is one row, and every
 *     concurrent call on that token therefore queues behind the same row lock.
 */

const SCOPE = `bench-${randomUUID().slice(0, 8)}`;
const WINDOW_SECONDS = 60;
// Far above anything the sweep reaches, so every call performs the full upsert.
// A refused call costs exactly the same statement — the limiter has no early
// return — but pinning the limit high keeps the measured path the accepted one.
const LIMIT = 10_000_000;
// Calls per measured phase. 2,000 made each phase ~2s, and phase-to-phase
// scatter at that length was ±25% — wide enough to read a trend that was not
// there. 5,000 puts every phase above 4s of steady state.
const CALLS = 5000;

let url: string;

interface Sample {
	label: string;
	concurrency: number;
	calls: number;
	seconds: number;
	perSecond: number;
	p50: number;
	p95: number;
	p99: number;
	max: number;
}

const samples: Sample[] = [];

function connect(max: number): { db: Db; close: () => Promise<void> } {
	const client = postgres(url, { max });
	return { db: drizzle(client, { schema }), close: () => client.end() };
}

function percentile(sorted: number[], p: number): number {
	const index = Math.ceil((p / 100) * sorted.length) - 1;
	return sorted[Math.min(sorted.length - 1, Math.max(0, index))] ?? 0;
}

/**
 * `calls` upserts spread over `concurrency` in-flight callers, each awaiting
 * its own call before issuing the next — which is what an HTTP handler does.
 * `key(n)` decides whether they all land on one row or on distinct ones.
 */
async function measure(
	label: string,
	options: { db: Db; concurrency: number; calls: number; key: (n: number) => string }
): Promise<Sample> {
	const durations: number[] = [];
	let issued = 0;

	const started = performance.now();
	await Promise.all(
		Array.from({ length: options.concurrency }, async () => {
			for (;;) {
				const n = issued++;
				if (n >= options.calls) return;

				const callStarted = performance.now();
				await consumeRateLimit(options.db, {
					key: options.key(n),
					limit: LIMIT,
					windowSeconds: WINDOW_SECONDS
				});
				durations.push(performance.now() - callStarted);
			}
		})
	);
	const seconds = (performance.now() - started) / 1000;

	durations.sort((a, b) => a - b);
	const sample: Sample = {
		label,
		concurrency: options.concurrency,
		calls: durations.length,
		seconds,
		perSecond: durations.length / seconds,
		p50: percentile(durations, 50),
		p95: percentile(durations, 95),
		p99: percentile(durations, 99),
		max: durations[durations.length - 1] ?? 0
	};

	samples.push(sample);
	return sample;
}

function report(sample: Sample): void {
	console.log(
		[
			sample.label.padEnd(34),
			`c=${String(sample.concurrency).padStart(3)}`,
			`${sample.calls.toString().padStart(5)} calls`,
			`${sample.perSecond.toFixed(0).padStart(6)}/s`,
			`p50 ${sample.p50.toFixed(2).padStart(7)}ms`,
			`p95 ${sample.p95.toFixed(2).padStart(7)}ms`,
			`p99 ${sample.p99.toFixed(2).padStart(7)}ms`,
			`max ${sample.max.toFixed(2).padStart(8)}ms`
		].join('  ')
	);
}

beforeAll(async () => {
	const value = process.env.TEST_DATABASE_URL;
	if (!value) throw new Error('TEST_DATABASE_URL is unset — the pg globalSetup did not run');
	url = value;

	/**
	 * A container that has just applied 30-odd migrations is still checkpointing
	 * and autovacuuming, and the first measured phase pays for it: on the first
	 * run of this file the opening phase reported 301/s and p95 9.9ms while
	 * three later phases at the same concurrency all agreed at 890–1040/s and
	 * p95 1.4–1.7ms. A per-phase warmup did not cover it, because what needed
	 * warming was the database, not the plan cache. So the whole run is warmed
	 * once, here, before anything is recorded.
	 */
	const { db, close } = connect(8);
	await measure('global warmup (discarded)', {
		db,
		concurrency: 8,
		calls: CALLS,
		key: (n) => rateLimitKey(SCOPE, `global-warm-${n % 64}`)
	});
	samples.pop();
	await close();
});

afterAll(() => {
	console.log('');
	console.log('label,concurrency,calls,seconds,per_second,p50_ms,p95_ms,p99_ms,max_ms');
	for (const sample of samples) {
		console.log(
			[
				sample.label,
				sample.concurrency,
				sample.calls,
				sample.seconds.toFixed(3),
				sample.perSecond.toFixed(1),
				sample.p50.toFixed(3),
				sample.p95.toFixed(3),
				sample.p99.toFixed(3),
				sample.max.toFixed(3)
			].join(',')
		);
	}
});

describe('consumeRateLimit cost', () => {
	it('records the host it ran on', async () => {
		const { db, close } = connect(1);
		const [row] = await db.execute<{ version: string }>(sql`select version() as version`);

		console.log('');
		console.log(`node        ${process.version}`);
		console.log(`platform    ${process.platform}/${process.arch}`);
		console.log(`cpu         ${cpus()[0]?.model ?? 'unknown'} × ${cpus().length}`);
		console.log(`memory      ${(totalmem() / 1024 ** 3).toFixed(0)} GiB`);
		console.log(`postgres    ${row?.version ?? 'unknown'}`);
		console.log('');

		await close();
	});

	// The floor: one connection, one caller at a time, no contention possible.
	// This is the number a single-token consumer polling in a loop would see.
	it('sequential on one connection', async () => {
		const { db, close } = connect(1);
		const key = rateLimitKey(SCOPE, 'sequential-one-row');

		// The row and this connection's plan cache; the database itself was
		// warmed in beforeAll.
		await measure('warmup (discarded)', { db, concurrency: 1, calls: 200, key: () => key });
		samples.pop();

		report(
			await measure('sequential, one key', { db, concurrency: 1, calls: CALLS, key: () => key })
		);
		report(
			await measure('sequential, fresh key per call', {
				db,
				concurrency: 1,
				calls: CALLS,
				key: (n) => rateLimitKey(SCOPE, `sequential-fresh-${n}`)
			})
		);

		await close();
	});

	// The interesting case. Every caller updates the same row, so Postgres
	// serialises them on that row's lock for the duration of each statement.
	// Aggregate throughput is what one busy token can actually be charged at.
	it('concurrent on one key', async () => {
		for (const concurrency of [1, 2, 4, 8, 16, 32, 64]) {
			const { db, close } = connect(concurrency);
			const key = rateLimitKey(SCOPE, `contended-${concurrency}`);

			await measure('warmup (discarded)', { db, concurrency, calls: 100, key: () => key });
			samples.pop();

			report(
				await measure('contended, one key', { db, concurrency, calls: CALLS, key: () => key })
			);
			await close();
		}
	});

	// The contrast: the same concurrency spread across distinct rows, so the
	// row lock is never the queue. The gap between this and the row above is
	// the cost of contention specifically, rather than of the statement.
	it('concurrent on distinct keys', async () => {
		for (const concurrency of [1, 8, 32, 64]) {
			const { db, close } = connect(concurrency);

			await measure('warmup (discarded)', {
				db,
				concurrency,
				calls: 100,
				key: (n) => rateLimitKey(SCOPE, `warm-${concurrency}-${n}`)
			});
			samples.pop();

			report(
				await measure('uncontended, distinct keys', {
					db,
					concurrency,
					calls: CALLS,
					key: (n) => rateLimitKey(SCOPE, `spread-${concurrency}-${n}`)
				})
			);
			await close();
		}
	});
});
