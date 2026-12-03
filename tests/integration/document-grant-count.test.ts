import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { documentGrantCount } from '../../src/lib/server/access/grants';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, accessGrantDocument } from '../../src/lib/server/db/schema';
import { seedDocument, seedGrant, seedRequester, SeededRows } from '../setup/fixtures';

/**
 * What A6's take-down warning counts. The number goes next to a confirm
 * checkbox on a destructive action, so it being wrong in either direction is a
 * real cost: too low and an operator takes down a document people are relying
 * on, too high and they refuse a take-down that would have cost nothing.
 *
 * **Every case asserts a delta, never an absolute.** `grantCoversDocument()`
 * matches on the granted *tier* as well as on explicit rows, so any live grant
 * elsewhere in this shared database with a `request`-tier scope covers a
 * freshly seeded `request`-tier document too. A baseline of zero is not
 * guaranteed and depends on which spec file ran first — the flake class
 * CLAUDE.md documents.
 */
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

/** A published request-tier document, registered for this file's cleanup. */
async function documentRow(): Promise<string> {
	const id = await seedDocument(db, {
		slug: `count-${randomUUID().slice(0, 8)}`,
		tier: 'request'
	});
	seeded.documents.push(id);
	return id;
}

/**
 * A grant naming this document explicitly, so coverage is never the variable —
 * only liveness is. `seedGrant` creates no tier or group rows, so the explicit
 * row is the only thing that matches.
 */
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
	// §4-live includes `pending_acceptance`: nobody has accepted, the clock is
	// running, and taking the document away would take away what they were
	// invited to. This is the case that separates §4's reading from
	// `grantConfersDocument`, which requires `expires_at > now()` and would
	// score this zero.
	const documentId = await documentRow();
	const before = await documentGrantCount(db, documentId);

	await grantFor(documentId, {
		expiresAt: null,
		acceptanceDueAt: new Date(Date.now() + 86_400_000)
	});

	expect(await documentGrantCount(db, documentId)).toBe(before + 1);
});

it('does not count a revoked, an expired or a lapsed grant', async () => {
	// All three have already stopped conferring the document, so counting them
	// would tell an operator that a take-down costs more than it does. Three
	// grants added and the count unchanged is the assertion.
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
