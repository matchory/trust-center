import { randomUUID } from 'node:crypto';
import { and, count, eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import {
	addDocumentFile,
	createCategory,
	createDocument,
	setDocumentTranslation,
	updateDocument
} from '../../src/lib/server/content/documents';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent, document, documentCategory } from '../../src/lib/server/db/schema';
import { newStorageKey } from '../../src/lib/server/storage/local';
import { cleanupAccess, seedAccess, signInAs, type AccessSeed } from '../helpers/access';
import { blankPdf } from '../helpers/pdf';
import { storage } from '../helpers/theme';

/**
 * What the log says left through the download routes. Which methods reach a
 * GET handler is decided by the framework in front of the routes, so it is
 * held over HTTP against the built server.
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

async function downloadEvents(fileIds: string[]): Promise<number> {
	const [row] = await db
		.select({ n: count() })
		.from(auditEvent)
		.where(
			and(eq(auditEvent.action, 'document.downloaded'), inArray(auditEvent.subjectId, fileIds))
		);
	return Number(row!.n);
}

test('a request that downloads nothing records no download', async ({ page, context }) => {
	const pub = await seedPublicDocument();
	const seed = await seedAccess(db, { ready: 2, waiting: 0 });
	seeds.push(seed);
	await signInAs(db, context, seed.requesterId, 'en');

	const gated = seed.ready[0]!.fileId;
	const bundled = seed.ready.map((doc) => doc.fileId);

	// HEAD transfers no body, so no download happened and none may be logged.
	let before = await downloadEvents([pub.fileId]);
	await page.request.head(`/api/documents/${pub.fileId}`);
	expect.soft(await downloadEvents([pub.fileId]), 'HEAD /api/documents/{fileId}').toBe(before);

	before = await downloadEvents([gated]);
	await page.request.head(`/en/access/documents/${gated}`);
	expect.soft(await downloadEvents([gated]), 'HEAD /en/access/documents/{fileId}').toBe(before);

	before = await downloadEvents(bundled);
	await page.request.head('/en/access/documents/all');
	expect.soft(await downloadEvents(bundled), 'HEAD /en/access/documents/all').toBe(before);

	// A navigation another site started is not the person asking for the archive.
	before = await downloadEvents(bundled);
	await page.request.get('/en/access/documents/all', {
		headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }
	});
	expect
		.soft(await downloadEvents(bundled), 'cross-site GET /en/access/documents/all')
		.toBe(before);

	// Positive control: a real download is recorded at once, so the counts
	// above were read after the requests had done whatever they were going to.
	before = await downloadEvents([gated]);
	const real = await page.request.get(`/en/access/documents/${gated}`);
	expect(real.status()).toBe(200);
	expect(await downloadEvents([gated])).toBe(before + 1);
});
