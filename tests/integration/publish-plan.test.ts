import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';

/**
 * `INDEX-NULLS-ORDERING`'s guard, and the second time this repository has been
 * bitten by the same silent defect — `queue-plan.test.ts` is the first, and its
 * comment names the shape: **`.desc()` emits `DESC NULLS LAST`, while a bare
 * `ORDER BY x DESC` means `DESC NULLS FIRST`**, and Postgres treats those as
 * different orderings even on a `NOT NULL` column. The index is then used for
 * its predicate and the plan sorts anyway. No error, no slower measurement of
 * the thing you measured, just the benefit gone with the index's name sitting
 * in the plan.
 *
 * So this asserts the **absence of a `Sort` node**, not the presence of the
 * index's name — a name assertion passes on an index that has stopped helping,
 * which is precisely the failure being guarded.
 *
 * The SQL is `lastPublishedAt`'s, character for character, because the index is
 * **partial**: Postgres matches a partial index by comparing predicates, so a
 * copy that has drifted from the query leaves the planner with nothing to
 * offer. Copying it here rather than capturing it through a drizzle logger is
 * the one departure from `queue-plan.test.ts`, and it is forced — that query is
 * raw `db.execute` rather than the query builder, so there is no logger seam.
 * The copy is therefore load-bearing: if `lastPublishedAt` changes and this does
 * not, the case fails rather than quietly measuring something else.
 */
const LAST_PUBLISHED_SQL = `
		SELECT at::text AS at
		FROM audit_event
		WHERE action LIKE '%.published'
		ORDER BY seq DESC
		LIMIT 1
	`;

let sql: postgres.Sql;

beforeAll(() => {
	sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
});

afterAll(async () => {
	await sql.end();
});

it('serves the Overview’s last-publish read from the index without sorting', async () => {
	// `enable_seqscan` off for `queue-plan.test.ts`'s reason: a table holding a
	// handful of rows is cheapest to scan whatever indexes exist, so the question
	// has to be *can this plan be produced at all* rather than *what will the
	// planner choose*. `enable_bitmapscan` off for the subtler one: a bitmap scan
	// uses the index and still sorts, because a bitmap is built in heap order and
	// has thrown the ordering away — and ordering is the entire point of a
	// `LIMIT 1` over an append-only table.
	const plan = await sql.begin(async (tx) => {
		await tx.unsafe('SET LOCAL enable_seqscan = off');
		await tx.unsafe('SET LOCAL enable_bitmapscan = off');
		const rows = await tx.unsafe(`EXPLAIN ${LAST_PUBLISHED_SQL}`);
		return rows.map((row) => row['QUERY PLAN']).join('\n');
	});

	expect(plan).not.toContain('Sort');
	expect(plan).toContain('audit_event_published_idx');
});
