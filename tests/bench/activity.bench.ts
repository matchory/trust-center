import { cpus, totalmem } from 'node:os';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, it } from 'vitest';
import * as schema from '../../src/lib/server/db/schema';
import { readActivity, serializeActivityPage } from '../../src/lib/server/rest/activity';
import { recordRead } from '../../src/lib/server/rest/reads';
import { verifyAgentToken } from '../../src/lib/server/http/agent-auth';
import { consumeRateLimit, rateLimitKey } from '../../src/lib/server/ratelimit';
import { createApiClient } from '../helpers/api-client';
import { seedStaff } from '../setup/fixtures';
import type { ActivityCursor } from '../../src/lib/server/rest/activity';
import type { Db } from '../../src/lib/server/db';

/**
 * What one request the API rate limit *admits* on `/api/v2/activity` costs —
 * backlog item `ACTIVITY-COST`. `ratelimit.bench.ts` measured the limiter and
 * stopped there; at the default 120 calls/minute and `limit=500`, one client may
 * pull 60,000 audit rows a minute, and this is where that expense lives.
 *
 * Not a test, for the reason `ratelimit.bench.ts` gives. Run it by hand:
 *
 *   pnpm bench tests/bench/activity.bench.ts
 *
 * The request is the route's own sequence, called directly rather than over
 * HTTP so the number is the database's and not the adapter's: `verifyAgentToken`
 * and `consumeRateLimit` (what `authenticateAgent` does), then
 * `readActivity`, `recordRead` and `serializeActivityPage`.
 *
 * Measured at three ledger sizes. The expectation to check is that a page's
 * cost does not grow with the ledger: `readActivity` walks `audit_event_xid`'s
 * primary key rather than sorting by `xmin`, a system column Postgres cannot
 * index, which cost a scan of the whole ledger whatever the cursor (backlog
 * `ACTIVITY-SCAN`).
 */

const LIMIT = 500;
// Rows per INSERT. Each is its own transaction, so the ledger carries many
// distinct transaction ids, as a real one written event by event does, rather than one.
const BATCH = 10_000;
const SIZES = [10_000, 100_000, 1_000_000];
const CALLS = 40;

let url: string;
let presented: string;
let clientId: string;
let close: () => Promise<void>;
let db: Db;

interface Sample {
	label: string;
	ledger: number;
	concurrency: number;
	calls: number;
	rows: number;
	seconds: number;
	p50: number;
	p95: number;
	max: number;
}

const samples: Sample[] = [];

function percentile(sorted: number[], p: number): number {
	const index = Math.ceil((p / 100) * sorted.length) - 1;
	return sorted[Math.min(sorted.length - 1, Math.max(0, index))] ?? 0;
}

/** The handler's sequence, minus HTTP. Returns the number of rows served. */
async function request(target: Db, cursor: ActivityCursor | null): Promise<number> {
	const client = await verifyAgentToken(target, presented, 'https://trust.example.com/api/v2');
	if (client.kind !== 'service') throw new Error('bench secret did not resolve');
	await consumeRateLimit(target, {
		key: rateLimitKey('api2:service', client.principalId),
		// Far above the sweep, so every call takes the admitted path.
		limit: 10_000_000,
		windowSeconds: 60
	});
	const page = await readActivity(target, { cursor, limit: LIMIT });
	await recordRead(target, { principalId: client.principalId, events: page.events });
	serializeActivityPage(page);
	return page.events.length;
}

async function measure(
	label: string,
	ledger: number,
	options: { concurrency: number; calls: number; cursor: ActivityCursor | null }
): Promise<Sample> {
	const client = postgres(url, { max: options.concurrency });
	const target = drizzle(client, { schema }) as unknown as Db;
	const durations: number[] = [];
	let rows = 0;
	let issued = 0;

	// One discarded call per connection: plan cache and the client row.
	await Promise.all(
		Array.from({ length: options.concurrency }, () => request(target, options.cursor))
	);

	const started = performance.now();
	await Promise.all(
		Array.from({ length: options.concurrency }, async () => {
			while (issued++ < options.calls) {
				const callStarted = performance.now();
				// Not `rows += await …`: that reads `rows` before the await and
				// loses every other caller's update in between.
				const served = await request(target, options.cursor);
				rows += served;
				durations.push(performance.now() - callStarted);
			}
		})
	);
	const seconds = (performance.now() - started) / 1000;
	await client.end();

	durations.sort((a, b) => a - b);
	const sample: Sample = {
		label,
		ledger,
		concurrency: options.concurrency,
		calls: durations.length,
		rows,
		seconds,
		p50: percentile(durations, 50),
		p95: percentile(durations, 95),
		max: durations.at(-1) ?? 0
	};
	samples.push(sample);

	console.log(
		[
			`${ledger.toLocaleString('en').padStart(9)} rows`,
			sample.label.padEnd(26),
			`c=${String(sample.concurrency).padStart(2)}`,
			`${(sample.calls / seconds).toFixed(1).padStart(7)} req/s`,
			`${(rows / seconds).toFixed(0).padStart(8)} rows/s`,
			`p50 ${sample.p50.toFixed(1).padStart(7)}ms`,
			`p95 ${sample.p95.toFixed(1).padStart(7)}ms`,
			`max ${sample.max.toFixed(1).padStart(7)}ms`
		].join('  ')
	);
	return sample;
}

async function ledgerSize(): Promise<number> {
	const [row] = await db.execute<{ n: string }>(sql`SELECT count(*)::text AS n FROM audit_event`);
	return Number(row!.n);
}

/**
 * Appends synthetic events until the ledger holds `target` rows. The shape is
 * the shipped one's: a handful of actions, a uuid subject, a small `meta`, and
 * an IP and user agent that the projection must skip over.
 */
async function growTo(target: number): Promise<void> {
	for (let size = await ledgerSize(); size < target; size += BATCH) {
		const count = Math.min(BATCH, target - size);
		await db.execute(sql`
			INSERT INTO audit_event (actor_type, actor_id, action, subject_type, subject_id, ip, ua, request_id, meta)
			SELECT 'system', NULL,
			       (ARRAY['access_request.submitted','access_request.verified','access_grant.created',
			              'document.downloaded','api_token.read','document.published'])[1 + n % 6],
			       'access_request', gen_random_uuid()::text,
			       '203.0.113.' || (n % 250), 'Mozilla/5.0 (bench)', gen_random_uuid()::text,
			       jsonb_build_object('documentId', gen_random_uuid(), 'locale', 'de', 'n', n)
			FROM generate_series(1, ${count}) AS n
		`);
	}
	await db.execute(sql`VACUUM ANALYZE audit_event`);
}

/** The `(xid, seq)` of the row at `fraction` of the ledger, as a cursor. */
async function cursorAt(fraction: number): Promise<ActivityCursor> {
	const [row] = await db.execute<{ xid: string; seq: string }>(sql`
		-- Qualified: a bare seq in ORDER BY binds to the text alias of the same
		-- name, which orders 10000 before 9999.
		SELECT xid::text AS xid, seq::text AS seq FROM audit_event_xid
		ORDER BY audit_event_xid.xid, audit_event_xid.seq
		OFFSET (SELECT least(floor(count(*) * ${fraction}::float8), count(*) - 1)::bigint FROM audit_event_xid)
		LIMIT 1
	`);
	// Generation zero: the bench's own database, whose ids no rebuild has touched.
	return { generation: 0n, xid: BigInt(row!.xid), seq: BigInt(row!.seq) };
}

beforeAll(async () => {
	const value = process.env.TEST_DATABASE_URL;
	if (!value) throw new Error('TEST_DATABASE_URL is unset — the pg globalSetup did not run');
	url = value;
	const connection = postgres(url, { max: 2 });
	db = drizzle(connection, { schema }) as unknown as Db;
	close = () => connection.end();

	const staffId = await seedStaff(db);
	const client = await createApiClient(db, {
		name: 'activity bench',
		scopes: ['activity:read'],
		staffId
	});
	presented = client.secret;
	clientId = client.principalId;
});

afterAll(async () => {
	console.log('');
	console.log(
		'ledger,label,concurrency,calls,rows,seconds,req_per_s,rows_per_s,p50_ms,p95_ms,max_ms'
	);
	for (const s of samples) {
		console.log(
			[
				s.ledger,
				s.label,
				s.concurrency,
				s.calls,
				s.rows,
				s.seconds.toFixed(3),
				(s.calls / s.seconds).toFixed(1),
				(s.rows / s.seconds).toFixed(0),
				s.p50.toFixed(2),
				s.p95.toFixed(2),
				s.max.toFixed(2)
			].join(',')
		);
	}
	await close();
});

describe('/api/v2/activity cost at limit=500', () => {
	it('records the host it ran on', async () => {
		const [row] = await db.execute<{ version: string }>(sql`select version() as version`);
		console.log('');
		console.log(`node        ${process.version}`);
		console.log(`platform    ${process.platform}/${process.arch}`);
		console.log(`cpu         ${cpus()[0]?.model ?? 'unknown'} × ${cpus().length}`);
		console.log(`memory      ${(totalmem() / 1024 ** 3).toFixed(0)} GiB`);
		console.log(`postgres    ${row?.version ?? 'unknown'}`);
		console.log(`client      ${clientId}`);
		console.log('');
	});

	it('per request, by ledger size and cursor position', async () => {
		for (const size of SIZES) {
			await growTo(size);
			const ledger = await ledgerSize();

			// From the start (a new consumer), from half way (catching up), and
			// from the end (the steady-state poll that returns nothing new).
			await measure('first page', ledger, { concurrency: 1, calls: CALLS, cursor: null });
			await measure('mid-ledger page', ledger, {
				concurrency: 1,
				calls: CALLS,
				cursor: await cursorAt(0.5)
			});
			await measure('tail poll (empty page)', ledger, {
				concurrency: 1,
				calls: CALLS,
				cursor: await cursorAt(1)
			});
			// Several clients at once, each within its own budget: the database
			// is shared, the limit is not.
			await measure('first page', ledger, { concurrency: 8, calls: CALLS * 2, cursor: null });

			const plan = await db.execute<{ 'QUERY PLAN': string }>(sql`
				EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
				SELECT e.seq FROM audit_event_xid x
				JOIN audit_event e ON e.seq = x.seq
				WHERE x.xid < pg_snapshot_xmin(pg_current_snapshot())::text::bigint
				  AND (x.xid, x.seq) > (0, 0)
				ORDER BY x.xid, x.seq
				LIMIT ${LIMIT}
			`);
			console.log(plan.map((line) => `    ${line['QUERY PLAN']}`).join('\n'));
			console.log('');
		}
	});
});
