import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { ACTIVITY_IDS_FIT } from '../../tools/activity-ids.js';
import { streamHead } from '../../src/lib/server/audit/stream';
import { markAttested } from '../../src/lib/server/auditsink/attest';
import { buildBatch } from '../../src/lib/server/auditsink/reader';
import { rebuildBatch } from '../../src/lib/server/auditsink/ship';
import { schema, type Db } from '../../src/lib/server/db';
import { fanOut } from '../../src/lib/server/egress/fanout';
import { runAuditSinkBatch } from '../../src/lib/server/auditsink';
import { runEgressClaim } from '../../src/lib/server/egress';
import { createEndpoint } from '../helpers/egress';
import { awaitHorizon } from '../helpers/horizon';
import { ownDatabase } from '../helpers/own-database';

vi.mock('../../src/lib/server/auditsink/adapters', () => ({
	activeAdapters: () => [{ name: 's3', ship: async () => null, attest: async () => {} }]
}));
vi.mock('../../src/lib/server/config', () => ({
	getConfig: () => ({
		egress: { enabled: true, signingKey: undefined, channels: {} },
		auditSink: {
			enabled: true,
			batchRows: 500,
			maxAgeMs: 0,
			maxBytes: 8e6,
			attestIntervalMs: 60 * 60_000
		}
	})
}));

let own: Awaited<ReturnType<typeof ownDatabase>>;
let client: postgres.Sql;
let db: Db;
let logged: { query: string; params: unknown[] }[] = [];

beforeAll(async () => {
	own = await ownDatabase('stream_plan');
	client = postgres(own.url, { max: 2 });
	db = drizzle(client, {
		schema,
		logger: { logQuery: (query, params) => logged.push({ query, params }) }
	});

	await createEndpoint(db, ['plan.*']);
	for (let round = 0; round < 60; round++) {
		await client`
			INSERT INTO audit_event (actor_type, action)
			SELECT 'system', 'plan.fill' FROM generate_series(1, 500)
		`;
	}
	await client`ANALYZE audit_event, audit_event_xid`;
	await awaitHorizon(db);
});

afterAll(async () => {
	await client.end();
	await own.drop();
});

/** Scans and sorts priced out: one that is left means no index can serve the read. */
async function planOf(read: () => Promise<unknown>, { pricedOut = false } = {}): Promise<string> {
	logged = [];
	await read();
	const statement = logged.find((entry) => entry.query.includes('JOIN audit_event e'));
	if (!statement) throw new Error('no read of the stream was emitted');

	return client.begin(async (tx) => {
		if (pricedOut) {
			await tx.unsafe('SET LOCAL enable_seqscan = off');
			await tx.unsafe('SET LOCAL enable_bitmapscan = off');
			await tx.unsafe('SET LOCAL enable_sort = off');
		}
		const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
		return rows.map((row) => row['QUERY PLAN']).join('\n');
	});
}

const options = { batchRows: 500, maxAgeMs: 0, maxBytes: 8e6 };

it('reads a window of the log by index and in order, however long the log is', async () => {
	const plans = {
		sink: await planOf(() => buildBatch(db, options)),
		'sink, further on': await planOf(() => buildBatch(db, options)),
		webhooks: await planOf(() => db.transaction((tx) => fanOut(tx)))
	};

	for (const [reader, plan] of Object.entries(plans)) {
		expect(plan, reader).toContain('audit_event_xid_xid_seq_pk');
		expect(plan, reader).not.toMatch(/Seq Scan|Sort/);
	}
});

it('finds the rows of a batch cut before by their range', async () => {
	const batch = await buildBatch(db, options);
	const plan = await planOf(() => rebuildBatch(db, batch!.id), { pricedOut: true });

	expect(plan).toContain('audit_event_xid_xid_seq_pk');
	expect(plan).not.toMatch(/Seq Scan|Sort/);
});

it('counts the log at most once, not on every tick', async () => {
	// The attestation reports the size of the log, on its own interval.
	await markAttested(db, 's3', new Date());
	const tick = async () => {
		await runEgressClaim(db);
		await runAuditSinkBatch(db);
	};
	await tick();
	logged = [];
	await tick();

	expect(logged.some((entry) => entry.query.includes('JOIN audit_event e'))).toBe(true);
	expect(
		logged.map((entry) => entry.query).filter((q) => /count\(\*\) FROM audit_event/.test(q))
	).toEqual([]);
});

it('checks the ids and finds the head without reading the log', async () => {
	// EXPLAIN does not look inside a function.
	const [newest] = await client`
		SELECT prosrc AS body FROM pg_proc WHERE proname = 'audit_event_xid_newest'
	`;
	await client.begin(async (tx) => {
		await tx.unsafe('SET LOCAL enable_seqscan = off');
		for (const query of [ACTIVITY_IDS_FIT, newest!.body as string]) {
			const plan = await tx.unsafe(`EXPLAIN ${query}`);
			expect(plan.map((row) => row['QUERY PLAN']).join('\n')).not.toMatch(
				/Seq Scan on audit_(event|event_xid|batch)\b|Sort/
			);
		}
	});

	logged = [];
	await streamHead(db);
	const head = logged.at(-1)!;
	const plan = await client.unsafe(`EXPLAIN ${head.query}`, head.params as never[]);
	expect(plan.map((row) => row['QUERY PLAN']).join('\n')).not.toMatch(/Seq Scan|Sort/);
});
