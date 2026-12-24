import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { rolledBack } from '../helpers/db';
import { queryEvents, queryEventsForExport } from '../../src/lib/server/audit';
import { schema, type Db } from '../../src/lib/server/db';

/** Asserts the absence of a `Sort`: an index in the wrong order is named in the plan and sorted. */
let sql: postgres.Sql;
let db: Db;

let logged: { query: string; params: unknown[] }[] = [];

beforeAll(() => {
	sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
	db = drizzle(sql, {
		schema,
		logger: { logQuery: (query, params) => logged.push({ query, params }) }
	});
});

afterAll(async () => {
	await sql.end();
});

/** On a ledger of a size in use, rolled back: the log's triggers refuse DELETE. */
async function planOf(read: () => Promise<unknown>): Promise<string> {
	logged = [];
	await read();
	const statement = logged[0];
	if (!statement || logged.length !== 1) throw new Error('expected exactly one statement');

	return rolledBack(sql, async (tx) => {
		await tx.unsafe(
			`INSERT INTO audit_event (actor_type, action, subject_type, subject_id)
			 SELECT 'requester', 'document.downloaded', 'document', gen_random_uuid()::text
			 FROM generate_series(1, 100000)`
		);
		await tx.unsafe(
			`INSERT INTO audit_event (actor_type, action)
			 SELECT 'staff', 'plan.rare_action' FROM generate_series(1, 5)`
		);
		await tx.unsafe(
			`INSERT INTO audit_event (actor_type, action)
			 SELECT 'staff', 'plan.common_action' FROM generate_series(1, 2000)`
		);
		await tx.unsafe('ANALYZE audit_event');
		const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
		return rows.map((row) => row['QUERY PLAN']).join('\n');
	});
}

/** Either index on `action` finds a handful of rows; which one, and a sort of five, is a coin toss. */
function expectFoundByAction(plan: string) {
	expect(plan).toMatch(/Index Cond: \(+action = /);
	expect(plan).not.toContain('Seq Scan');
	expect(plan).not.toContain('audit_event_seq_unique');
}

it('finds a rare action without reading the ledger', async () => {
	expectFoundByAction(
		await planOf(() => queryEvents(db, { action: 'plan.rare_action', limit: 50 }))
	);
	expectFoundByAction(
		await planOf(() => queryEvents(db, { action: 'plan.rare_action', afterSeq: 1n, limit: 50 }))
	);
	expectFoundByAction(await planOf(() => queryEventsForExport(db, { action: 'plan.rare_action' })));
});

it('reads a page of a common action, newest first, in the index’s order', async () => {
	const plan = await planOf(() => queryEvents(db, { action: 'plan.common_action', limit: 50 }));

	expect(plan).toContain('audit_event_action_idx');
	expect(plan).not.toContain('Sort');
});

it('pages towards newer events of a common action by the same index', async () => {
	const plan = await planOf(() =>
		queryEvents(db, { action: 'plan.common_action', afterSeq: 1n, limit: 50 })
	);

	expect(plan).toContain('audit_event_action_idx');
	expect(plan).not.toContain('Sort');
});

it('exports a common action by the same index', async () => {
	const plan = await planOf(() => queryEventsForExport(db, { action: 'plan.common_action' }));

	expect(plan).toContain('audit_event_action_idx');
	expect(plan).not.toContain('Sort');
});
