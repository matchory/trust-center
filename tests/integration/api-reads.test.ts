import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { servicePrincipalRead, staffUser } from '../../src/lib/server/db/schema';
import { recordRead } from '../../src/lib/server/rest/reads';
import { createApiClient, deleteApiClients } from '../helpers/api-client';
import { seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;

// The clients and staff rows this file makes, so afterAll removes exactly them:
// a leaked row pins its client, and the client pins a staff row another file
// may be deleting.
const createdClientIds: string[] = [];
const createdStaffIds: string[] = [];

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await deleteApiClients(db, createdClientIds);
	await db.delete(staffUser).where(inArray(staffUser.id, createdStaffIds));
	await close();
});

async function clientId(): Promise<string> {
	const staffId = await seedStaff(db);
	createdStaffIds.push(staffId);

	const { principalId } = await createApiClient(db, { scopes: ['activity:read'], staffId });
	createdClientIds.push(principalId);
	return principalId;
}

function rowsFor(id: string) {
	return db
		.select()
		.from(servicePrincipalRead)
		.where(
			and(eq(servicePrincipalRead.principalId, id), eq(servicePrincipalRead.day, sql`current_date`))
		);
}

describe('read ledger', () => {
	it('collapses a day of reads into one row and widens the seq span', async () => {
		const id = await clientId();

		await recordRead(db, {
			principalId: id,
			events: [{ seq: '50' }, { seq: '60' }]
		});
		await recordRead(db, {
			principalId: id,
			events: [{ seq: '20' }, { seq: '90' }]
		});

		const [row] = await rowsFor(id);
		expect(row!.count).toBe(2);
		expect(row!.firstSeq).toBe(20n);
		expect(row!.lastSeq).toBe(90n);
	});

	it('counts an empty page without destroying the span', async () => {
		const id = await clientId();

		await recordRead(db, { principalId: id, events: [{ seq: '7' }] });
		await recordRead(db, { principalId: id, events: [] });

		const [row] = await rowsFor(id);
		expect(row!.count).toBe(2);
		// A poll that returned nothing must not null out what the client has seen.
		expect(row!.firstSeq).toBe(7n);
		expect(row!.lastSeq).toBe(7n);
	});
});
