import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { rolledBack } from '../helpers/db';

/**
 * Deleting a request or a requester reaches its magic links and grants
 * through their foreign keys, and Postgres runs each cascade as a query on the
 * referencing column, once per deleted row. Without an index that is a scan
 * of the whole table per row: the request sweep deleting two thousand
 * unverified requests beside two hundred thousand links took twelve seconds
 * inside its transaction, forty milliseconds with these indexes.
 *
 * The cascade's own query does not appear in EXPLAIN of the DELETE, so this
 * plans the statement Postgres issues for it: `WHERE $1 = column`, against a
 * table filled to a size in use and analysed, rolled back afterwards.
 */
let sql: postgres.Sql;

beforeAll(() => {
	sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
});

afterAll(async () => {
	await sql.end();
});

it('reaches a request’s or a requester’s links and grants by index', async () => {
	const plans = await rolledBack(sql, async (tx) => {
		await tx.unsafe(
			`INSERT INTO magic_link (token_hash, purpose, expires_at)
			 SELECT 'plan-' || g || '-' || gen_random_uuid(), 'verify_request', now()
			 FROM generate_series(1, 50000) g`
		);
		await tx.unsafe('ANALYZE magic_link');
		await tx.unsafe('ANALYZE access_grant');
		const plan = async (statement: string) =>
			(await tx.unsafe(`EXPLAIN ${statement}`, [crypto.randomUUID()]))
				.map((row) => row['QUERY PLAN'])
				.join('\n');
		return {
			linkByRequest: await plan('DELETE FROM ONLY magic_link WHERE $1 = request_id'),
			linkByRequester: await plan('DELETE FROM ONLY magic_link WHERE $1 = requester_id'),
			// `access_grant` is small in a test database, so whether it is scanned
			// says nothing; what can be asserted is that the index exists to choose.
			grantIndex: await tx.unsafe(
				`SELECT indexdef FROM pg_indexes WHERE indexname = 'access_grant_request_idx'`
			)
		};
	});

	expect(plans.linkByRequest).toContain('magic_link_request_idx');
	expect(plans.linkByRequest).not.toContain('Seq Scan');
	expect(plans.linkByRequester).toContain('magic_link_requester_idx');
	expect(plans.linkByRequester).not.toContain('Seq Scan');
	expect(plans.grantIndex[0]?.indexdef).toContain('(request_id)');
});
