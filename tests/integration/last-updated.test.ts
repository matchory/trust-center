import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	answer,
	certification,
	control,
	document,
	documentCategory,
	documentFile,
	postureStatement,
	subprocessor,
	updatePost
} from '../../src/lib/server/db/schema';
import { portalLastUpdated } from '../../src/lib/server/content/last-updated';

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

class Rollback extends Error {}

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.UTC(2026, 0, 1) + days * DAY);

/**
 * The answer is about the whole database, which the integration files share. As
 * in portal-presence.test.ts, each case withdraws every published row inside a
 * transaction it then rolls back, so it sees an empty portal and leaves nothing.
 */
async function inEmptyPortal(body: (tx: Db) => Promise<void>): Promise<void> {
	await db
		.transaction(async (tx) => {
			await tx.update(document).set({ status: 'draft' });
			await tx.update(certification).set({ published: false });
			await tx.update(control).set({ published: false });
			await tx.update(subprocessor).set({ published: false });
			await tx.update(answer).set({ visibility: 'internal' });
			await tx.update(postureStatement).set({ published: false });
			await tx.update(updatePost).set({ publishedAt: null });
			await body(tx as unknown as Db);
			throw new Rollback();
		})
		.catch((error) => {
			if (!(error instanceof Rollback)) throw error;
		});
}

async function insertDocument(tx: Db, status: 'draft' | 'published', updatedAt: Date) {
	const [category] = await tx
		.insert(documentCategory)
		.values({ slug: `last-updated-${crypto.randomUUID()}` })
		.returning({ id: documentCategory.id });
	const [row] = await tx
		.insert(document)
		.values({
			slug: `last-updated-${crypto.randomUUID()}`,
			categoryId: category!.id,
			tier: 'request',
			status,
			updatedAt
		})
		.returning({ id: document.id });
	return row!.id;
}

describe('portalLastUpdated', () => {
	it('is null when nothing is published', async () => {
		await inEmptyPortal(async (tx) => {
			expect(await portalLastUpdated(tx)).toBeNull();
		});
	});

	it('is the newest change to published content, and ignores drafts and scheduled posts', async () => {
		await inEmptyPortal(async (tx) => {
			await tx.insert(certification).values({
				slug: `last-updated-${crypto.randomUUID()}`,
				framework: 'ISO/IEC 27001:2022',
				issuer: 'Example CERT',
				published: true,
				updatedAt: at(1)
			});
			await insertDocument(tx, 'published', at(3));
			// Newer than everything published, and not published: must not count.
			await insertDocument(tx, 'draft', at(30));
			await tx.insert(updatePost).values({
				slug: `last-updated-${crypto.randomUUID()}`,
				kind: 'advisory',
				publishedAt: new Date(Date.now() + DAY)
			});
			expect(await portalLastUpdated(tx)).toEqual(at(3));

			// An update counts from the day it went out, not from its last edit.
			await tx.insert(updatePost).values({
				slug: `last-updated-${crypto.randomUUID()}`,
				kind: 'advisory',
				publishedAt: at(5),
				updatedAt: at(2)
			});
			expect(await portalLastUpdated(tx)).toEqual(at(5));
		});
	});

	it('counts a new file version of a published document', async () => {
		await inEmptyPortal(async (tx) => {
			const id = await insertDocument(tx, 'published', at(1));
			await tx.insert(documentFile).values({
				documentId: id,
				locale: 'en',
				version: 1,
				storageKey: `last-updated-${crypto.randomUUID()}`,
				sha256: 'a'.repeat(64),
				sizeBytes: 1,
				filename: 'report.pdf',
				contentType: 'application/pdf',
				isCurrent: true,
				createdAt: at(7)
			});
			expect(await portalLastUpdated(tx)).toEqual(at(7));
		});
	});
});
