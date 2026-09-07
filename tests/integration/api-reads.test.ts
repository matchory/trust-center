import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { apiToken, apiTokenRead, staffUser } from '../../src/lib/server/db/schema';
import { createToken } from '../../src/lib/server/api/tokens';
import { recordRead } from '../../src/lib/server/api/reads';
import { seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;

// The tokens and staff rows this file mints, so afterAll removes exactly them.
// It used to remove nothing at all, which is how `nda-delivery.test.ts`'s
// table-wide `delete(apiToken)` came to fail with a 23503 depending on file
// order: `api_token_read.token_id` and `api_token.created_by` are both NO
// ACTION, so a leaked ledger row pinned a token, and the token pinned a staff
// row somebody else was trying to delete.
const createdTokenIds: string[] = [];
const createdStaffIds: string[] = [];

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	// Children before parents: the ledger rows reference the token, the token
	// references the staff row, and neither reference cascades. No
	// `api_token_label` clause because `createToken` is called with no labels
	// here, so there are no such rows to remove.
	await db.delete(apiTokenRead).where(inArray(apiTokenRead.tokenId, createdTokenIds));
	await db.delete(apiToken).where(inArray(apiToken.id, createdTokenIds));
	await db.delete(staffUser).where(inArray(staffUser.id, createdStaffIds));
	await close();
});

async function tokenId(): Promise<string> {
	const staffId = await seedStaff(db);
	createdStaffIds.push(staffId);

	const { id } = await createToken(db, {
		name: 'reader',
		capabilities: ['activity:read'],
		expiresAt: null,
		staffId,
		labelIds: []
	});
	createdTokenIds.push(id);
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
			events: [{ seq: '50' }, { seq: '60' }]
		});
		await recordRead(db, {
			tokenId: id,
			events: [{ seq: '20' }, { seq: '90' }]
		});

		const [row] = await rowsFor(id);
		expect(row!.count).toBe(2);
		expect(row!.firstSeq).toBe(20n);
		expect(row!.lastSeq).toBe(90n);
	});

	it('counts an empty page without destroying the span', async () => {
		const id = await tokenId();

		await recordRead(db, { tokenId: id, events: [{ seq: '7' }] });
		await recordRead(db, { tokenId: id, events: [] });

		const [row] = await rowsFor(id);
		expect(row!.count).toBe(2);
		// A poll that returned nothing must not null out what the token has seen.
		expect(row!.firstSeq).toBe(7n);
		expect(row!.lastSeq).toBe(7n);
	});
});
