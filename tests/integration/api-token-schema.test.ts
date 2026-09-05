import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { apiToken } from '../../src/lib/server/db/schema';
import { rejectionCause } from '../helpers/db';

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

async function staffId(db: Db): Promise<string> {
	const rows = (await db.execute(sql`
		INSERT INTO staff_user (oidc_sub, email, name, role)
		VALUES (
			${`sub-${crypto.randomUUID()}`},
			${`${crypto.randomUUID()}@example.test`},
			'Test Staff',
			'admin'
		)
		RETURNING id
	`)) as unknown as { id: string }[];
	return rows[0]!.id;
}

describe('api_token schema', () => {
	it('refuses a capability outside the known set', async () => {
		const createdBy = await staffId(db);

		const cause = await rejectionCause(
			db.insert(apiToken).values({
				name: 'bad',
				lookup: `l-${crypto.randomUUID()}`,
				tokenHash: 'x'.repeat(64),
				capabilities: ['documents:delete'],
				createdBy
			})
		);

		expect(cause).toContain('api_token_capabilities_check');
	});

	it('refuses a token with no capability at all', async () => {
		const createdBy = await staffId(db);

		const cause = await rejectionCause(
			db.insert(apiToken).values({
				name: 'empty',
				lookup: `l-${crypto.randomUUID()}`,
				tokenHash: 'x'.repeat(64),
				capabilities: [],
				createdBy
			})
		);

		expect(cause).toContain('api_token_capabilities_nonempty');
	});

	it('refuses two tokens sharing a lookup', async () => {
		const createdBy = await staffId(db);
		const lookup = `l-${crypto.randomUUID()}`;
		const row = {
			name: 'first',
			lookup,
			tokenHash: 'x'.repeat(64),
			capabilities: ['activity:read'],
			createdBy
		};

		await db.insert(apiToken).values(row);
		const cause = await rejectionCause(db.insert(apiToken).values({ ...row, name: 'second' }));

		expect(cause).toContain('api_token_lookup');
	});
});
