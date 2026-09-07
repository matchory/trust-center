import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	accessRequestDocument,
	auditEvent,
	document,
	documentCategory,
	requester
} from '../../src/lib/server/db/schema';
import { downloads, funnel, demand, windowStart } from '../../src/lib/server/analytics';

let db: Db;
let close: () => Promise<void>;
const createdDocumentIds: string[] = [];
const createdCategoryIds: string[] = [];
const createdRequestIds: string[] = [];
const createdRequesterIds: string[] = [];
const marker = randomUUID();

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	// audit_event rows cannot be deleted (drizzle/0003-0004 block DELETE), which
	// is why every assertion below counts only rows carrying this file's marker.
	// Children before parents: access_request_document before access_request,
	// access_request before requester.
	await db
		.delete(accessRequestDocument)
		.where(inArray(accessRequestDocument.requestId, createdRequestIds));
	await db.delete(accessRequest).where(inArray(accessRequest.id, createdRequestIds));
	await db.delete(requester).where(inArray(requester.id, createdRequesterIds));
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

async function seedRequester(): Promise<string> {
	const [row] = await db
		.insert(requester)
		.values({
			email: `analytics-${randomUUID()}@acme.example`,
			name: 'A Person',
			company: 'Acme GmbH',
			companyDomain: 'acme.example',
			locale: 'de'
		})
		.returning({ id: requester.id });
	createdRequesterIds.push(row!.id);
	return row!.id;
}

async function seedRequest(requesterId: string, status: string): Promise<string> {
	// access_request_verification_check (drizzle/access.ts) requires an
	// unverified row to carry a submitted email and no requester, and every
	// other status to carry a requester and no submitted email — so 'unverified'
	// cannot reuse the seeded requester id the way every other status does.
	const [row] = await db
		.insert(accessRequest)
		.values(
			status === 'unverified'
				? { status, submittedEmail: `analytics-${randomUUID()}@acme.example` }
				: { requesterId, status }
		)
		.returning({ id: accessRequest.id });
	createdRequestIds.push(row!.id);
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

describe('funnel', () => {
	it('counts requests by status inside the window', async () => {
		const person = await seedRequester();
		await seedRequest(person, 'pending');
		await seedRequest(person, 'approved');
		await seedRequest(person, 'denied');

		const result = await funnel(db, 30);

		expect(result.submitted).toBeGreaterThanOrEqual(3);
		expect(result.approved).toBeGreaterThanOrEqual(1);
		expect(result.denied).toBeGreaterThanOrEqual(1);
	});

	// `unverified` is a submission nobody proved control of. Counting it as
	// verified would make the funnel's first drop-off invisible, which is the
	// most interesting number on it.
	it('does not count an unverified request as verified', async () => {
		const person = await seedRequester();
		const before = await funnel(db, 30);

		await seedRequest(person, 'unverified');

		const after = await funnel(db, 30);
		expect(after.submitted).toBe(before.submitted + 1);
		expect(after.verified).toBe(before.verified);
	});
});

describe('demand', () => {
	it('ranks the documents people ask for', async () => {
		const person = await seedRequester();
		const wanted = await seedDocument(`analytics-wanted-${randomUUID()}`);
		const first = await seedRequest(person, 'pending');
		const second = await seedRequest(person, 'pending');

		await db.insert(accessRequestDocument).values([
			{ requestId: first, documentId: wanted },
			{ requestId: second, documentId: wanted }
		]);

		const result = await demand(db, 30);
		const entry = result.find((row) => row.slug.startsWith('analytics-wanted-'));
		expect(entry?.requests).toBe(2);
	});
});
