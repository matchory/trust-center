import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { documentGrantCount } from '../../src/lib/server/access/coverage';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, accessGrantDocument } from '../../src/lib/server/db/schema';
import { seedDocument, seedGrant, seedRequester, SeededRows } from '../setup/fixtures';

// Deltas only: a live grant on the tier from another file covers these documents too.
let db: Db;
let close: () => Promise<void>;

const seeded = new SeededRows();

beforeAll(async () => {
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
});

afterAll(async () => {
	await seeded.cleanUp(db);
	await close();
});

async function documentRow(): Promise<string> {
	const id = await seedDocument(db, {
		slug: `count-${randomUUID().slice(0, 8)}`,
		tier: 'request'
	});
	seeded.documents.push(id);
	return id;
}

async function grantFor(documentId: string, fields: Parameters<typeof seedGrant>[1]) {
	const requesterId = await seedRequester(db, { email: `count-${randomUUID()}@count.example` });
	seeded.requesters.push(requesterId);

	const grantId = await seedGrant(db, { ...fields, requesterId });
	seeded.grants.push(grantId);

	await db.insert(accessGrantDocument).values({ grantId, documentId });
	return grantId;
}

it('counts a running grant that names the document', async () => {
	const documentId = await documentRow();
	const before = await documentGrantCount(db, documentId);

	await grantFor(documentId, { expiresAt: new Date(Date.now() + 86_400_000) });

	expect(await documentGrantCount(db, documentId)).toBe(before + 1);
});

it('counts an inert grant, because its holder has not lost anything yet', async () => {
	const documentId = await documentRow();
	const before = await documentGrantCount(db, documentId);

	await grantFor(documentId, {
		expiresAt: null,
		acceptanceDueAt: new Date(Date.now() + 86_400_000)
	});

	expect(await documentGrantCount(db, documentId)).toBe(before + 1);
});

it('does not count a revoked, an expired or a lapsed grant', async () => {
	const documentId = await documentRow();
	const before = await documentGrantCount(db, documentId);

	const revoked = await grantFor(documentId, { expiresAt: new Date(Date.now() + 86_400_000) });
	await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, revoked));

	await grantFor(documentId, { expiresAt: new Date(Date.now() - 86_400_000) });
	await grantFor(documentId, {
		expiresAt: null,
		acceptanceDueAt: new Date(Date.now() - 86_400_000)
	});

	expect(await documentGrantCount(db, documentId)).toBe(before);
});

it('does not count a live grant that covers a different document', async () => {
	const mine = await documentRow();
	const theirs = await documentRow();
	const before = await documentGrantCount(db, mine);

	await grantFor(theirs, { expiresAt: new Date(Date.now() + 86_400_000) });

	expect(await documentGrantCount(db, mine)).toBe(before);
});
