import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { listRequestsForAdmin, statusesForSegment } from '../../src/lib/server/access/requests';
import { schema, type Db } from '../../src/lib/server/db';

/**
 * `QUEUE-JOIN-BEFORE-LIMIT`'s guard, and it exists because of a failure mode
 * CLAUDE.md names: **Postgres matches a partial index by comparing predicates**,
 * so `access_request_created_idx`'s `where` and the queue's `where` must stay
 * identical or the index is silently unused — no error, no failing assertion,
 * just the seq scan back again.
 *
 * So this asserts the *plan*, not a row. And it EXPLAINs the SQL
 * `listRequestsForAdmin` actually emitted rather than a copy of it written out
 * here: a copy only proves that the copy still matches the index, which is the
 * half of the drift nobody needs help noticing.
 *
 * Both cases run the caller the index exists for: the Overview's embedded
 * queue, All segment, five rows. Neither of the other two callers belongs here.
 * The queue screen's own read is unlimited — it wants every row, so the planner
 * sorts at the end whatever indexes exist, and the index buys it nothing. A
 * segment naming its statuses is selective enough that the planner already
 * reached the requester by primary key. Pinning either would be freezing a
 * choice that was never the problem, and both did exactly that: the unlimited
 * case passed alone and failed inside the suite, where a few more rows moved
 * the costs.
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
 * The queue's own first statement — the ordered read the index is for. The
 * later statements in that function count documents and tiers for the rows this
 * one returned, and they are keyed by id, which is already a primary key.
 *
 * The two `SET LOCAL`s are what make the assertion possible at test scale, and
 * they change the question from *what will the planner choose* to **can this
 * plan be produced at all** — which is the property that survives the table
 * growing, and the only one a database holding a handful of rows can answer.
 *
 * A small table is cheapest to scan whatever indexes exist, so `enable_seqscan`
 * goes off. `enable_bitmapscan` goes off for a subtler reason: a bitmap scan
 * *does* use this index and still sorts afterwards, because a bitmap is built
 * in heap order and has thrown the index's ordering away. Ordering is the whole
 * point here — it is what lets the limit apply under the join — so a case that
 * allowed a bitmap scan would pass on an index that had stopped delivering the
 * benefit.
 *
 * What neither setting can fake is availability: a partial index whose
 * predicate Postgres cannot prove applies is not offered at any cost, so a
 * predicate that has drifted leaves the planner sorting `access_request_status_idx`
 * and both cases below fail.
 */
async function queuePlan(): Promise<string> {
	logged = [];
	await listRequestsForAdmin(db, { statuses: statusesForSegment('all'), limit: 5 });

	const statement = logged[0];
	if (!statement) throw new Error('listRequestsForAdmin emitted no statement');

	return sql.begin(async (tx) => {
		await tx.unsafe('SET LOCAL enable_seqscan = off');
		await tx.unsafe('SET LOCAL enable_bitmapscan = off');
		// Fresh statistics, then sorting priced out, and both for one reason: this
		// case failed about once in twelve full runs and never alone. With no
		// statistics the planner happens to prefer the ordered index; once
		// autovacuum has analysed the table mid-suite it knows how few rows there
		// are and finds `access_request_status_idx` plus a sort cheaper. ANALYZE
		// puts every run in that second state rather than leaving it to timing,
		// and `enable_sort = off` asks the real question again: a sort is still
		// planned when nothing else can deliver the order, which is exactly the
		// drifted-index case, and that was checked by dropping the index.
		await tx.unsafe('ANALYZE access_request');
		await tx.unsafe('ANALYZE requester');
		await tx.unsafe('SET LOCAL enable_sort = off');
		// A separate switch: with only `enable_sort` off, the planner may still
		// pick another index plus an Incremental Sort when the statistics favour
		// it, and the test then fails on whichever plan won that run.
		await tx.unsafe('SET LOCAL enable_incremental_sort = off');
		const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
		return rows.map((row) => row['QUERY PLAN']).join('\n');
	});
}

it('serves the Overview’s five rows from the index, and joins by primary key', async () => {
	const plan = await queuePlan();

	// One case, because it is one property in four steps and no step is
	// separately assertable: the index is available, so the rows arrive ordered,
	// so the limit applies under the join, so five requesters are fetched by
	// primary key instead of all of them hashed.
	//
	// The `Sort` assertion is the one that earns its keep. The first version of
	// this index was declared `DESC NULLS LAST` against a query asking for a bare
	// `ORDER BY … DESC`, which Postgres reads as `NULLS FIRST`; it used the index
	// for its predicate and sorted anyway. Every measurement was unchanged and
	// the whole benefit was gone — with the index's name right there in the plan.
	expect(plan).toContain('access_request_created_idx');
	expect(plan).not.toContain('Sort');
	expect(plan).toContain('requester_pkey');
	expect(plan).not.toContain('Hash Join');
});
