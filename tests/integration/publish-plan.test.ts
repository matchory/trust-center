import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';

/**
 * A copy of `lastPublishedAt`'s SQL, since a raw `db.execute` cannot be captured through a logger.
 * Keep the two identical, or this proves nothing about the partial index.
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
	const plan = await sql.begin(async (tx) => {
		await tx.unsafe('SET LOCAL enable_seqscan = off');
		await tx.unsafe('SET LOCAL enable_bitmapscan = off');
		const rows = await tx.unsafe(`EXPLAIN ${LAST_PUBLISHED_SQL}`);
		return rows.map((row) => row['QUERY PLAN']).join('\n');
	});

	expect(plan).not.toContain('Sort');
	expect(plan).toContain('audit_event_published_idx');
});
