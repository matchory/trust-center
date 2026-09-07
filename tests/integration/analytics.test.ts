import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent, document, documentCategory } from '../../src/lib/server/db/schema';
import { downloads, windowStart } from '../../src/lib/server/analytics';

let db: Db;
let close: () => Promise<void>;
const createdDocumentIds: string[] = [];
const createdCategoryIds: string[] = [];
const marker = randomUUID();

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	// audit_event rows cannot be deleted (drizzle/0003-0004 block DELETE), which
	// is why every assertion below counts only rows carrying this file's marker.
	await db.delete(document).where(inArray(document.id, createdDocumentIds));
	await db.delete(documentCategory).where(inArray(documentCategory.id, createdCategoryIds));
	await close();
});

async function seedDocument(slug: string): Promise<string> {
	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `analytics-cat-${randomUUID()}`, position: 0 })
		.returning({ id: documentCategory.id });
	createdCategoryIds.push(category!.id);

	const [row] = await db
		.insert(document)
		.values({ slug, categoryId: category!.id, tier: 'public', position: 0 })
		.returning({ id: document.id });
	createdDocumentIds.push(row!.id);
	return row!.id;
}

async function seedDownload(documentId: string, tier: string, at: Date) {
	await db.insert(auditEvent).values({
		at,
		actorType: 'requester',
		action: 'document.downloaded',
		subjectType: 'document_file',
		subjectId: randomUUID(),
		meta: { documentId, tier, watermarked: tier !== 'public', marker }
	});
}

describe('downloads', () => {
	it('splits public from gated and ranks documents, inside the window', async () => {
		const publicDoc = await seedDocument(`analytics-public-${randomUUID()}`);
		const gatedDoc = await seedDocument(`analytics-gated-${randomUUID()}`);
		const inside = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);

		await seedDownload(publicDoc, 'public', inside);
		await seedDownload(publicDoc, 'public', inside);
		await seedDownload(gatedDoc, 'request', inside);

		const result = await downloads(db, 30);

		expect(typeof result.publicCount).toBe('number');
		expect(result.publicCount).toBeGreaterThanOrEqual(2);
		expect(result.gatedCount).toBeGreaterThanOrEqual(1);
		const top = result.top.find((entry) => entry.slug.startsWith('analytics-public-'));
		expect(top?.count).toBe(2);
	});

	// The bound is the whole design (spec §2): a scan that is not bounded by the
	// window is one bounded by the deployment's age.
	it('excludes an event one second outside the window', async () => {
		const doc = await seedDocument(`analytics-old-${randomUUID()}`);
		const outside = new Date(windowStart(7).getTime() - 1000);

		await seedDownload(doc, 'public', outside);

		const result = await downloads(db, 7);
		expect(result.top.some((entry) => entry.slug.startsWith('analytics-old-'))).toBe(false);
	});
});
