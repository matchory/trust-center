import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	documentCategory,
	documentFile,
	document as documentTable
} from '../../src/lib/server/db/schema';
import {
	addDocumentFile,
	createCategory,
	createDocument,
	deleteDocument,
	deleteDocumentFile,
	getDocumentForAdmin,
	listPortalDocuments,
	listPublicDocuments,
	setCategoryTranslation,
	setDocumentTranslation,
	updateDocument
} from '../../src/lib/server/content/documents';
import { createLocalStorage, newStorageKey } from '../../src/lib/server/storage/local';
import type { StorageAdapter } from '../../src/lib/server/storage';
import { readPdfPageCount } from '../../src/lib/server/upload';
import { blankPdf } from '../helpers/pdf';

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

beforeEach(async () => {
	// Content tables, unlike audit_event, are ordinary state and may be cleared
	// between tests. Deleting the category cascades to its documents.
	await db.delete(documentTable);
	await db.delete(documentCategory);
});

async function seedPublishedDocument(overrides: { tier?: 'public' | 'request' | 'nda' } = {}) {
	const categoryId = await createCategory(db, { slug: 'legal', position: 0 });
	await setCategoryTranslation(db, categoryId, 'de', { name: 'Rechtliches' });
	await setCategoryTranslation(db, categoryId, 'en', { name: 'Legal' });

	const documentId = await createDocument(db, {
		slug: 'avv',
		categoryId,
		tier: overrides.tier ?? 'public',
		position: 0
	});
	await setDocumentTranslation(db, documentId, 'de', {
		title: 'Auftragsverarbeitungsvertrag',
		summary: 'AVV nach Art. 28 DSGVO'
	});
	await updateDocument(db, documentId, { status: 'published' });

	return { categoryId, documentId };
}

describe('document repository', () => {
	it('lists a published public document under its category', async () => {
		await seedPublishedDocument();

		const categories = await listPublicDocuments(db, { locale: 'de', defaultLocale: 'de' });

		expect(categories).toHaveLength(1);
		expect(categories[0]?.name).toBe('Rechtliches');
		expect(categories[0]?.documents[0]?.title).toBe('Auftragsverarbeitungsvertrag');
		expect(categories[0]?.documents[0]?.isTranslationFallback).toBe(false);
	});

	it('hides a draft document from the portal', async () => {
		const categoryId = await createCategory(db, { slug: 'legal', position: 0 });
		await setCategoryTranslation(db, categoryId, 'de', { name: 'Rechtliches' });
		const documentId = await createDocument(db, { slug: 'draft', categoryId, position: 0 });
		await setDocumentTranslation(db, documentId, 'de', { title: 'Entwurf', summary: null });

		const categories = await listPublicDocuments(db, { locale: 'de', defaultLocale: 'de' });

		expect(categories.flatMap((category) => category.documents)).toHaveLength(0);
	});

	it('hides a published document whose tier is not public', async () => {
		// The gate itself is Phase 2. The filter is here from the start so the
		// security regression test in Task 6 can be permanent rather than
		// waiting for the machinery it guards.
		await seedPublishedDocument({ tier: 'request' });

		const categories = await listPublicDocuments(db, { locale: 'de', defaultLocale: 'de' });

		expect(categories.flatMap((category) => category.documents)).toHaveLength(0);
	});

	it('lists gated documents for the portal, with their tier', async () => {
		const { categoryId } = await seedPublishedDocument({ tier: 'request' });
		const ndaId = await createDocument(db, {
			slug: 'pentest',
			categoryId,
			tier: 'nda',
			position: 1
		});
		await setDocumentTranslation(db, ndaId, 'de', { title: 'Pentest-Bericht', summary: null });
		await updateDocument(db, ndaId, { status: 'published' });

		const categories = await listPortalDocuments(db, { locale: 'de', defaultLocale: 'de' });

		expect(categories.flatMap((category) => category.documents).map((doc) => [doc.slug, doc.tier])) //
			.toEqual([
				['avv', 'request'],
				['pentest', 'nda']
			]);
	});

	it('never returns a file for a gated document, even when one is current', async () => {
		// The tier badge and the request link are public; the file id is the one
		// thing that must not reach the HTML, because it is the download URL.
		const { documentId } = await seedPublishedDocument({ tier: 'request' });
		await addDocumentFile(db, {
			documentId,
			locale: 'de',
			storageKey: 'gated-key',
			sha256: 'a'.repeat(64),
			sizeBytes: 12,
			filename: 'avv.pdf',
			contentType: 'application/pdf',
			validFrom: null,
			validUntil: null,
			uploadedByStaffId: null
		});

		const categories = await listPortalDocuments(db, { locale: 'de', defaultLocale: 'de' });
		const doc = categories.flatMap((category) => category.documents)[0];

		expect(doc?.tier).toBe('request');
		expect(doc?.file).toBeNull();
	});

	it('still carries the file of a public document listed for the portal', async () => {
		const { documentId } = await seedPublishedDocument();
		await addDocumentFile(db, {
			documentId,
			locale: 'de',
			storageKey: 'public-key',
			sha256: 'b'.repeat(64),
			sizeBytes: 12,
			filename: 'avv.pdf',
			contentType: 'application/pdf',
			validFrom: null,
			validUntil: null,
			uploadedByStaffId: null
		});

		const categories = await listPortalDocuments(db, { locale: 'de', defaultLocale: 'de' });
		const doc = categories.flatMap((category) => category.documents)[0];

		expect(doc?.tier).toBe('public');
		expect(doc?.file?.filename).toBe('avv.pdf');
	});

	it('dates a document by its last edit or its newest current file, whichever is later', async () => {
		// A gated row carries the date too: a date is not a download URL.
		const { documentId } = await seedPublishedDocument({ tier: 'request' });
		const edited = new Date('2026-03-01T00:00:00Z');
		await db
			.update(documentTable)
			.set({ updatedAt: edited })
			.where(eq(documentTable.id, documentId));

		const listed = async () =>
			(await listPortalDocuments(db, { locale: 'de', defaultLocale: 'de' }))[0]?.documents[0];
		expect((await listed())?.updatedAt).toEqual(edited);

		// Uploading a new version does not touch the document row, and is still
		// the change a reviewer most wants dated.
		await addDocumentFile(db, {
			documentId,
			locale: 'de',
			storageKey: 'dated-key',
			sha256: 'e'.repeat(64),
			sizeBytes: 12,
			filename: 'avv.pdf',
			contentType: 'application/pdf',
			validFrom: null,
			validUntil: null,
			uploadedByStaffId: null
		});
		const updatedAt = (await listed())?.updatedAt;
		expect(updatedAt).toBeInstanceOf(Date);
		expect(updatedAt!.getTime()).toBeGreaterThan(edited.getTime());
	});

	it('falls back to the default locale and says so', async () => {
		await seedPublishedDocument();

		const categories = await listPublicDocuments(db, { locale: 'en', defaultLocale: 'de' });
		const doc = categories[0]?.documents[0];

		expect(doc?.title).toBe('Auftragsverarbeitungsvertrag');
		expect(doc?.isTranslationFallback).toBe(true);
		expect(doc?.translationLocale).toBe('de');
	});

	it('omits an entity with no translation in any served locale', async () => {
		const categoryId = await createCategory(db, { slug: 'legal', position: 0 });
		await setCategoryTranslation(db, categoryId, 'de', { name: 'Rechtliches' });
		const documentId = await createDocument(db, { slug: 'untitled', categoryId, position: 0 });
		await updateDocument(db, documentId, { status: 'published' });

		const categories = await listPublicDocuments(db, { locale: 'de', defaultLocale: 'de' });

		expect(categories.flatMap((category) => category.documents)).toHaveLength(0);
	});

	it('attaches the current file for the requested locale', async () => {
		const { documentId } = await seedPublishedDocument();
		await addDocumentFile(db, {
			documentId,
			locale: 'de',
			storageKey: 'ab/cd/11111111-1111-4111-8111-111111111111',
			sha256: 'a'.repeat(64),
			sizeBytes: 1024,
			filename: 'avv-de.pdf',
			contentType: 'application/pdf',
			validFrom: new Date('2026-01-01T00:00:00Z'),
			validUntil: new Date('2027-01-01T00:00:00Z'),
			uploadedByStaffId: null
		});

		const categories = await listPublicDocuments(db, { locale: 'de', defaultLocale: 'de' });
		const doc = categories[0]?.documents[0];

		expect(doc?.file?.filename).toBe('avv-de.pdf');
		expect(doc?.file?.version).toBe(1);
		expect(doc?.isFileFallback).toBe(false);
	});

	it('falls back to the default locale file and says so', async () => {
		const { documentId } = await seedPublishedDocument();
		await addDocumentFile(db, {
			documentId,
			locale: 'de',
			storageKey: 'ab/cd/11111111-1111-4111-8111-111111111111',
			sha256: 'a'.repeat(64),
			sizeBytes: 1024,
			filename: 'avv-de.pdf',
			contentType: 'application/pdf',
			validFrom: null,
			validUntil: null,
			uploadedByStaffId: null
		});

		const categories = await listPublicDocuments(db, { locale: 'en', defaultLocale: 'de' });

		expect(categories[0]?.documents[0]?.isFileFallback).toBe(true);
	});

	it('supersedes the previous version, leaving exactly one current file per locale', async () => {
		const { documentId } = await seedPublishedDocument();
		const common = {
			documentId,
			locale: 'de' as const,
			sha256: 'a'.repeat(64),
			sizeBytes: 10,
			contentType: 'application/pdf',
			validFrom: null,
			validUntil: null,
			uploadedByStaffId: null
		};

		await addDocumentFile(db, {
			...common,
			storageKey: 'ab/cd/11111111-1111-4111-8111-111111111111',
			filename: 'v1.pdf'
		});
		await addDocumentFile(db, {
			...common,
			storageKey: 'ab/cd/22222222-2222-4222-8222-222222222222',
			filename: 'v2.pdf'
		});

		const admin = await getDocumentForAdmin(db, documentId);
		const current = admin?.files.filter((file) => file.isCurrent) ?? [];

		expect(current).toHaveLength(1);
		expect(current[0]?.filename).toBe('v2.pdf');
		expect(current[0]?.version).toBe(2);
		// Superseded versions are retained: spec section 9 records which file
		// version was actually retrieved, so the row must outlive the upload.
		expect(admin?.files).toHaveLength(2);
	});

	it('stores the page count the upload guard already read', async () => {
		const { documentId } = await seedPublishedDocument();
		// The route persists exactly this value: the count `readPdfPageCount`
		// computed to enforce the cap, never a second parse of the same bytes.
		const pageCount = await readPdfPageCount(await blankPdf(3), 10);

		await addDocumentFile(db, {
			documentId,
			locale: 'de',
			storageKey: 'ab/cd/33333333-3333-4333-8333-333333333333',
			sha256: 'c'.repeat(64),
			sizeBytes: 1024,
			filename: 'avv-de.pdf',
			contentType: 'application/pdf',
			pageCount,
			validFrom: null,
			validUntil: null,
			uploadedByStaffId: null
		});

		const admin = await getDocumentForAdmin(db, documentId);

		expect(pageCount).toBe(3);
		expect(admin?.files[0]?.pageCount).toBe(3);
	});

	it('leaves the page count null for a file that has none', async () => {
		// Nothing counts pages in a non-PDF, and no row written before this
		// column existed has a count either — hence nullable, and hence a
		// caller that has nothing to record simply omits it.
		const { documentId } = await seedPublishedDocument();

		await addDocumentFile(db, {
			documentId,
			locale: 'de',
			storageKey: 'ab/cd/44444444-4444-4444-8444-444444444444',
			sha256: 'd'.repeat(64),
			sizeBytes: 64,
			filename: 'controls.csv',
			contentType: 'text/csv',
			validFrom: null,
			validUntil: null,
			uploadedByStaffId: null
		});

		const admin = await getDocumentForAdmin(db, documentId);

		expect(admin?.files[0]?.pageCount).toBeNull();
	});

	it('rejects a duplicate slug', async () => {
		const categoryId = await createCategory(db, { slug: 'legal', position: 0 });
		await createDocument(db, { slug: 'avv', categoryId, position: 0 });

		await expect(createDocument(db, { slug: 'avv', categoryId, position: 1 })).rejects.toThrow();
	});
});

describe('deleting documents and their files', () => {
	const staffUserId = randomUUID();
	let storage: StorageAdapter;
	/** Fails every delete, as a store that stays down through the retries does. */
	let failing: StorageAdapter;

	beforeEach(async () => {
		storage = createLocalStorage(await mkdtemp(join(tmpdir(), 'document-delete-')));
		failing = { ...storage, delete: () => Promise.reject(new Error('store unavailable')) };
	});

	async function seedFile(documentId: string): Promise<{ fileId: string; key: string }> {
		const key = newStorageKey();
		const stored = await storage.put(key, new TextEncoder().encode('%PDF-1.7'));
		const fileId = await addDocumentFile(db, {
			documentId,
			locale: 'de',
			storageKey: key,
			sha256: stored.sha256,
			sizeBytes: stored.size,
			filename: 'avv.pdf',
			contentType: 'application/pdf',
			validFrom: null,
			validUntil: null,
			uploadedByStaffId: null
		});
		return { fileId, key };
	}

	async function events(action: string, subjectId: string) {
		return db
			.select()
			.from(auditEvent)
			.where(and(eq(auditEvent.action, action), eq(auditEvent.subjectId, subjectId)));
	}

	it('keeps a file, and records nothing, when its object cannot be deleted', async () => {
		// Deleting the row before the object, outside a transaction, left an
		// object nothing named, and the throw skipped the audit event.
		const { documentId } = await seedPublishedDocument();
		const { fileId, key } = await seedFile(documentId);
		const input = {
			fileId,
			documentId,
			actor: { type: 'staff' as const, id: staffUserId },
			ip: undefined
		};

		await expect(deleteDocumentFile(db, { ...input, storage: failing })).rejects.toThrow(
			'store unavailable'
		);
		expect(await db.select().from(documentFile).where(eq(documentFile.id, fileId))).toHaveLength(1);
		expect(await events('document_file.deleted', fileId)).toHaveLength(0);

		expect(await deleteDocumentFile(db, { ...input, storage })).toBe(true);
		expect(await db.select().from(documentFile).where(eq(documentFile.id, fileId))).toHaveLength(0);
		expect(await storage.stat(key)).toBeNull();
		expect(await events('document_file.deleted', fileId)).toHaveLength(1);
	});

	it('records a file deletion once, however often it is submitted', async () => {
		const { documentId } = await seedPublishedDocument();
		const { fileId } = await seedFile(documentId);
		const input = {
			fileId,
			documentId,
			actor: { type: 'staff' as const, id: staffUserId },
			ip: undefined,
			storage
		};

		expect(await deleteDocumentFile(db, input)).toBe(true);
		expect(await deleteDocumentFile(db, input)).toBe(false);
		expect(await events('document_file.deleted', fileId)).toHaveLength(1);
	});

	it("does not delete another document's file", async () => {
		const { documentId } = await seedPublishedDocument();
		const { fileId, key } = await seedFile(documentId);
		const otherId = await createDocument(db, {
			slug: 'other',
			categoryId: (await getDocumentForAdmin(db, documentId))!.categoryId,
			position: 1
		});

		const input = {
			fileId,
			documentId: otherId,
			actor: { type: 'staff' as const, id: staffUserId },
			ip: undefined,
			storage
		};
		expect(await deleteDocumentFile(db, input)).toBe(false);
		expect(await db.select().from(documentFile).where(eq(documentFile.id, fileId))).toHaveLength(1);
		expect(await storage.stat(key)).not.toBeNull();
		expect(await events('document_file.deleted', fileId)).toHaveLength(0);
	});

	it('keeps a document, and records nothing, when one of its objects cannot be deleted', async () => {
		const { documentId } = await seedPublishedDocument();
		const { key } = await seedFile(documentId);
		const input = {
			id: documentId,
			actor: { type: 'staff' as const, id: staffUserId },
			ip: undefined
		};

		// The caller's transaction is what makes a storage failure undo the rows.
		const deleteIn = (store: StorageAdapter) =>
			db.transaction((tx) => deleteDocument(tx as unknown as Db, { ...input, storage: store }));

		await expect(deleteIn(failing)).rejects.toThrow('store unavailable');
		expect(await getDocumentForAdmin(db, documentId)).not.toBeNull();
		expect(await events('document.deleted', documentId)).toHaveLength(0);

		await deleteIn(storage);
		expect(await getDocumentForAdmin(db, documentId)).toBeNull();
		expect(await storage.stat(key)).toBeNull();
		expect(await events('document.deleted', documentId)).toHaveLength(1);
	});
});
