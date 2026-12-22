import { cpus, totalmem } from 'node:os';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, it } from 'vitest';
import * as schema from '../../src/lib/server/db/schema';
import { consumeRateLimit, rateLimitKey } from '../../src/lib/server/ratelimit';
import type { Db } from '../../src/lib/server/db';

const SCOPE = `bench-${randomUUID().slice(0, 8)}`;
const WINDOW_SECONDS = 60;
const LIMIT = 10_000_000;
// At 2,000 calls the phases scattered by ±25%, wide enough to show a trend that was not there.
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

	/** A freshly migrated container still checkpoints and vacuums, which slows the first phase. */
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

	it('sequential on one connection', async () => {
		const { db, close } = connect(1);
		const key = rateLimitKey(SCOPE, 'sequential-one-row');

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
