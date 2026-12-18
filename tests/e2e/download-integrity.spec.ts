import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import {
	addDocumentFile,
	createCategory,
	createDocument,
	setDocumentTranslation,
	updateDocument
} from '../../src/lib/server/content/documents';
import { createDb, type Db } from '../../src/lib/server/db';
import { document, documentCategory, documentFile } from '../../src/lib/server/db/schema';
import { newStorageKey } from '../../src/lib/server/storage/local';
import { cleanupAccess, seedAccess, signInAs, type AccessSeed } from '../helpers/access';
import { blankPdf } from '../helpers/pdf';
import { storage } from '../helpers/theme';

/**
 * Which file id a download route still answers for, held over HTTP against the
 * built server: a replaced file is one the operator withdrew.
 */

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
const seeds: AccessSeed[] = [];
const publicDocuments: { documentId: string; categoryId: string; keys: string[] }[] = [];

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	for (const seed of seeds) await cleanupAccess(db, seed);
	for (const seeded of publicDocuments) {
		await db.delete(document).where(eq(document.id, seeded.documentId));
		await db.delete(documentCategory).where(eq(documentCategory.id, seeded.categoryId));
		for (const key of seeded.keys) await storage().delete(key);
	}
	await closeDb();
});

async function storePdf(keys: string[]) {
	const stored = await storage().put(newStorageKey(), await blankPdf(1));
	keys.push(stored.key);
	return stored;
}

/** A published public document with one English file; returns that file's id. */
async function seedPublicDocument(): Promise<{
	documentId: string;
	fileId: string;
	keys: string[];
}> {
	const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
	const categoryId = await createCategory(db, { slug: `download-${suffix}`, position: 96 });
	const documentId = await createDocument(db, {
		slug: `download-public-${suffix}`,
		categoryId,
		tier: 'public',
		position: 0
	});
	const keys: string[] = [];
	publicDocuments.push({ documentId, categoryId, keys });
	await setDocumentTranslation(db, documentId, 'en', { title: 'Public overview', summary: null });
	await updateDocument(db, documentId, { status: 'published' });
	const fileId = await addFile(documentId, keys);
	return { documentId, fileId, keys };
}

async function addFile(documentId: string, keys: string[]): Promise<string> {
	const stored = await storePdf(keys);
	return addDocumentFile(db, {
		documentId,
		locale: 'en',
		storageKey: stored.key,
		sha256: stored.sha256,
		sizeBytes: stored.size,
		filename: 'overview.pdf',
		contentType: 'application/pdf',
		validFrom: null,
		validUntil: null,
		uploadedByStaffId: null
	});
}

async function isCurrent(fileId: string): Promise<boolean> {
	const [row] = await db
		.select({ isCurrent: documentFile.isCurrent })
		.from(documentFile)
		.where(eq(documentFile.id, fileId));
	return row!.isCurrent;
}

test('a replaced file is no longer served by its old id, on the public or the gated route', async ({
	page,
	context
}) => {
	// Public: replace the file of a published public document.
	const pub = await seedPublicDocument();
	const publicOld = pub.fileId;
	const publicCurrent = await addFile(pub.documentId, pub.keys);
	expect(await isCurrent(publicOld)).toBe(false);
	expect(await isCurrent(publicCurrent)).toBe(true);

	// Gated: replace the English file of a request-tier document the requester holds.
	const seed = await seedAccess(db, { ready: 1, waiting: 0 });
	seeds.push(seed);
	const gatedOld = seed.ready[0]!.fileId;
	const gatedCurrent = await addFile(seed.ready[0]!.id, seed.storageKeys);
	expect(await isCurrent(gatedOld)).toBe(false);
	await signInAs(db, context, seed.requesterId, 'en');

	// Positive controls: the current files are delivered.
	expect((await page.request.get(`/api/documents/${publicCurrent}`)).status()).toBe(200);
	expect((await page.request.get(`/en/access/documents/${gatedCurrent}`)).status()).toBe(200);

	// A superseded file answers exactly as an unknown id does.
	const unknown = await page.request.get(`/api/documents/${randomUUID()}`);
	expect(unknown.status()).toBe(404);

	const publicStale = await page.request.get(`/api/documents/${publicOld}`);
	expect.soft(publicStale.status(), 'public route, superseded file id').toBe(404);

	const gatedStale = await page.request.get(`/en/access/documents/${gatedOld}`);
	expect.soft(gatedStale.status(), 'gated route, superseded file id').toBe(404);
});
