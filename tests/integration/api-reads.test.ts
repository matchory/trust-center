import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { apiTokenRead } from '../../src/lib/server/db/schema';
import { createToken } from '../../src/lib/server/api/tokens';
import { recordRead } from '../../src/lib/server/api/reads';
import { insertStaffUser } from '../helpers/db';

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

async function tokenId(): Promise<string> {
	const { id } = await createToken(db, {
		name: 'reader',
		capabilities: ['activity:read'],
		expiresAt: null,
		staffId: await insertStaffUser(db)
	});
	return id;
}

function rowsFor(id: string) {
	return db
		.select()
		.from(apiTokenRead)
		.where(and(eq(apiTokenRead.tokenId, id), eq(apiTokenRead.day, sql`current_date`)));
}

describe('read ledger', () => {
	it('collapses a day of reads into one row and widens the seq span', async () => {
		const id = await tokenId();

		await recordRead(db, {
			tokenId: id,
			events: [{ seq: '50' }, { seq: '60' }] as never
		});
		await recordRead(db, {
			tokenId: id,
			events: [{ seq: '20' }, { seq: '90' }] as never
		});

		const [row] = await rowsFor(id);
		expect(row!.count).toBe(2);
		expect(row!.firstSeq).toBe(20n);
		expect(row!.lastSeq).toBe(90n);
	});

	it('counts an empty page without destroying the span', async () => {
		const id = await tokenId();

		await recordRead(db, { tokenId: id, events: [{ seq: '7' }] as never });
		await recordRead(db, { tokenId: id, events: [] });

		const [row] = await rowsFor(id);
		expect(row!.count).toBe(2);
		// A poll that returned nothing must not null out what the token has seen.
		expect(row!.firstSeq).toBe(7n);
		expect(row!.lastSeq).toBe(7n);
	});
});
