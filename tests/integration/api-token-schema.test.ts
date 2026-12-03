import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { apiToken } from '../../src/lib/server/db/schema';
import { API_CAPABILITIES, type ApiCapability } from '../../src/lib/api-types';
import { rejectionCause } from '../helpers/db';
import { seedStaff } from '../setup/fixtures';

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

describe('api_token schema', () => {
	// The CHECK spells its values out rather than interpolating API_CAPABILITIES
	// (the house style for every check in `db/schema/**`), so this is what keeps
	// the two in sync: a capability added to the constant without an ALTER fails
	// here, not the first time a mint form submits it.
	it('accepts every capability the application knows about', async () => {
		const createdBy = await seedStaff(db);

		for (const capability of API_CAPABILITIES) {
			await db.insert(apiToken).values({
				name: capability,
				lookup: `l-${crypto.randomUUID()}`,
				tokenHash: 'x'.repeat(64),
				capabilities: [capability],
				createdBy
			});
		}
	});

	it('refuses a capability outside the known set', async () => {
		const createdBy = await seedStaff(db);

		const cause = await rejectionCause(
			db.insert(apiToken).values({
				name: 'bad',
				lookup: `l-${crypto.randomUUID()}`,
				tokenHash: 'x'.repeat(64),
				// Deliberately outside the type: the CHECK is what this asserts.
				capabilities: ['documents:delete'] as never,
				createdBy
			})
		);

		expect(cause).toContain('api_token_capabilities_check');
	});

	it('refuses a token with no capability at all', async () => {
		const createdBy = await seedStaff(db);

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
		const createdBy = await seedStaff(db);
		const lookup = `l-${crypto.randomUUID()}`;
		const row = {
			name: 'first',
			lookup,
			tokenHash: 'x'.repeat(64),
			capabilities: ['activity:read' as ApiCapability],
			createdBy
		};

		await db.insert(apiToken).values(row);
		const cause = await rejectionCause(db.insert(apiToken).values({ ...row, name: 'second' }));

		expect(cause).toContain('api_token_lookup');
	});
});
