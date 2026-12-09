import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { rejectionCause } from '../helpers/db';

/**
 * The closed vocabularies of the OAuth tables (operations spec §Identity and
 * OAuth). A CHECK fires before the foreign keys, so a dangling grant id is
 * enough to reach it and nothing is written either way.
 */
let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

it("oauth_token kind check rejects 'other'", async () => {
	expect(
		await rejectionCause(
			db.execute(sql`
				INSERT INTO oauth_token (grant_id, kind, token_hash, expires_at)
				VALUES (${randomUUID()}, 'other', ${randomUUID()}, now())
			`)
		)
	).toMatch(/oauth_token_kind_check/);
});

it("pending_action outcome check rejects 'maybe'", async () => {
	expect(
		await rejectionCause(
			db.execute(sql`
				INSERT INTO pending_action (grant_id, operation, input, description, expires_at, outcome)
				VALUES (${randomUUID()}, 'controls.update', '{}'::jsonb, 'x', now(), 'maybe')
			`)
		)
	).toMatch(/pending_action_outcome_check/);
});

it("pending_action confirmed_via check rejects 'email'", async () => {
	expect(
		await rejectionCause(
			db.execute(sql`
				INSERT INTO pending_action (grant_id, operation, input, description, expires_at, confirmed_via)
				VALUES (${randomUUID()}, 'controls.update', '{}'::jsonb, 'x', now(), 'email')
			`)
		)
	).toMatch(/pending_action_confirmed_via_check/);
});
