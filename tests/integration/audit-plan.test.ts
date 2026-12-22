import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { queryEvents, queryEventsForExport } from '../../src/lib/server/audit';
import { schema, type Db } from '../../src/lib/server/db';

/**
 * The audit log filtered by one action must not read the whole ledger. A rare
 * action, newest first, a page at a time: with nothing indexing `action`, the
 * planner walked `audit_event_seq_unique` backwards and filtered, which for an
 * action written once a year is every row the log holds.
 *
 * As in `queue-plan.test.ts`, this EXPLAINs the SQL `queryEvents` and the CSV
 * export actually emitted, and asserts the absence of a `Sort` node: an index
 * whose order does not match the query's is used for its first column and the
 * plan sorts anyway, with its name still in the plan.
 */
let sql: postgres.Sql;
let db: Db;

/** Every statement the query builder emitted, in order. */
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

/**
 * The plan of the one statement `read` emits, on a ledger of a size in use: a
 * hundred thousand downloads and a handful of settings changes. Nothing else is
 * forced; on a table this size the planner's choice is the answer. The rows are
 * rolled back with the transaction, statistics included, which is the only way
 * to remove them from a table whose triggers refuse DELETE.
 */
async function planOf(read: () => Promise<unknown>): Promise<string> {
	logged = [];
	await read();
	const statement = logged[0];
	if (!statement || logged.length !== 1) throw new Error('expected exactly one statement');

	return sql.begin(async (tx) => {
		await tx.unsafe(
			`INSERT INTO audit_event (actor_type, action, subject_type, subject_id)
			 SELECT 'requester', 'document.downloaded', 'document', gen_random_uuid()::text
			 FROM generate_series(1, 100000)`
		);
		await tx.unsafe(
			`INSERT INTO audit_event (actor_type, action)
			 SELECT 'staff', 'plan.rare_action' FROM generate_series(1, 5)`
		);
		await tx.unsafe('ANALYZE audit_event');
		const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
		return rows.map((row) => row['QUERY PLAN']).join('\n');
	});
}

it('reads a page of one action, newest first, by index and without sorting', async () => {
	const plan = await planOf(() => queryEvents(db, { action: 'plan.rare_action', limit: 50 }));

	expect(plan).toContain('audit_event_action_idx');
	expect(plan).not.toContain('Sort');
});

it('pages towards newer events of one action by the same index', async () => {
	const plan = await planOf(() =>
		queryEvents(db, { action: 'plan.rare_action', afterSeq: 1n, limit: 50 })
	);

	expect(plan).toContain('audit_event_action_idx');
	expect(plan).not.toContain('Sort');
});

it('exports one action by the same index', async () => {
	const plan = await planOf(() => queryEventsForExport(db, { action: 'plan.rare_action' }));

	expect(plan).toContain('audit_event_action_idx');
	expect(plan).not.toContain('Sort');
});
