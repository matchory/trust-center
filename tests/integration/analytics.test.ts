import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	accessRequestDocument,
	auditEvent,
	document,
	documentCategory,
	requester
} from '../../src/lib/server/db/schema';
import {
	downloads,
	funnel,
	demand,
	windowStart,
	companies,
	companyDetail
} from '../../src/lib/server/analytics';
import { seedStaff } from '../setup/fixtures';
import { createLocalStorage } from '../../src/lib/server/storage/local';
import { purgeRequester } from '../../src/lib/server/purge';

// `purgeRequester` deletes the acceptance-record objects a requester owns. This
// requester has none, so the adapter is never asked for anything — the same
// stand-in `purge.test.ts` uses under the name `noStorage`.
const noStorage = createLocalStorage('./data/storage');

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
	// audit_event rows cannot be deleted (drizzle/0003-0004 block DELETE), so
	// this file's download events outlive it. Nothing below reads `marker` —
	// isolation comes from the unique slug each fixture document is seeded with,
	// and from asserting on deltas rather than on absolute totals. `marker`
	// stays in the seeded `meta` as a way to find these rows by hand.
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
	//
	// Asserted as a `publicCount` delta, not as absence from `result.top`: `top`
	// is `LIMIT 10` ordered by count, so once ten other documents have a
	// download inside the window, an out-of-window row is absent from it however
	// the bound behaves — the assertion would go quietly vacuous. A count that
	// must not move cannot.
	it('excludes an event one second outside the window', async () => {
		const doc = await seedDocument(`analytics-old-${randomUUID()}`);
		const outside = new Date(windowStart(7).getTime() - 1000);

		const before = await downloads(db, 7);
		await seedDownload(doc, 'public', outside);
		const after = await downloads(db, 7);

		expect(after.publicCount).toBe(before.publicCount);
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
		// No existing test required `verified` to increase, so this would pass
		// against an implementation that hardcoded `verified: 0`. All three
		// requests seeded above are verified (none is 'unverified').
		expect(result.verified).toBeGreaterThanOrEqual(2);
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

describe('companies', () => {
	it('ranks by activity within the window', async () => {
		const person = await seedRequester();
		await seedRequest(person, 'pending');

		const result = await companies(db, 30);
		const entry = result.find((row) => row.domain === 'acme.example');
		expect(entry?.requests).toBeGreaterThanOrEqual(1);
	});
});

describe('companyDetail', () => {
	it('lists the requesters at a domain', async () => {
		const person = await seedRequester();

		const detail = await companyDetail(db, 'acme.example');
		expect(detail.requesters.some((row) => row.id === person)).toBe(true);
	});

	/**
	 * Fix round 1, spec §4: naming the people and naming the downloads and never
	 * joining them defeats the report's whole purpose — "who at your company
	 * accessed which documents, and when." Each download must carry the
	 * requester who made it.
	 */
	it('attributes a download to the requester who made it', async () => {
		const person = await seedRequester();
		const doc = await seedDocument(`analytics-attributed-${randomUUID()}`);

		await db.insert(auditEvent).values({
			actorType: 'requester',
			actorId: person,
			action: 'document.downloaded',
			subjectType: 'document_file',
			subjectId: randomUUID(),
			meta: { documentId: doc, tier: 'request', watermarked: true, marker }
		});

		const detail = await companyDetail(db, 'acme.example');
		const row = detail.downloads.find((entry) => entry.slug.startsWith('analytics-attributed-'));

		expect(row?.requesterId).toBe(person);
		expect(row?.requesterName).toBe('A Person');
	});

	/**
	 * `document` rows are hard-deleted, and an `innerJoin` dropped the download
	 * with them — so the report was silently incomplete for its subject while
	 * its own disclosure paragraph named erasure as the only reason a download
	 * could be missing. The row survives, named by the id the event itself
	 * carries, and prefixed so nobody reads a bare uuid as a document's name.
	 */
	it('keeps a download whose document was deleted afterwards, named by its id', async () => {
		const person = await seedRequester();
		const doc = await seedDocument(`analytics-deleted-${randomUUID()}`);

		await db.insert(auditEvent).values({
			actorType: 'requester',
			actorId: person,
			action: 'document.downloaded',
			subjectType: 'document_file',
			subjectId: randomUUID(),
			meta: { documentId: doc, tier: 'request', watermarked: true, marker }
		});

		await db.delete(document).where(eq(document.id, doc));

		const detail = await companyDetail(db, 'acme.example');
		const row = detail.downloads.find((entry) => entry.slug.endsWith(doc));

		expect(row?.slug).toBe(`deleted document ${doc}`);
		expect(row?.requesterName).toBe('A Person');
	});

	/**
	 * Spec §4.1, and the test this whole subsystem most needs. Erasure empties
	 * `company_domain` and nulls `actor_id`, so an erased requester leaves the
	 * company entirely while their downloads stay in the ledger unattributed.
	 * The consequence — a global total that does not move and an attributed
	 * total that drops — is what the report has to state in words, and it is a
	 * discrepancy somebody would otherwise "fix".
	 */
	it('drops an erased requester from the company but keeps their downloads in the ledger', async () => {
		const person = await seedRequester();
		const doc = await seedDocument(`analytics-erasure-${randomUUID()}`);
		const staffId = await seedStaff(db);

		await db.insert(auditEvent).values({
			actorType: 'requester',
			actorId: person,
			action: 'document.downloaded',
			subjectType: 'document_file',
			subjectId: randomUUID(),
			meta: { documentId: doc, tier: 'request', watermarked: true, marker }
		});

		const before = await downloads(db, 30);
		expect((await companyDetail(db, 'acme.example')).requesters.some((r) => r.id === person)).toBe(
			true
		);
		// Establish the baseline the post-purge assertion below is compared
		// against — without it, an always-empty `downloads` array would pass
		// that assertion identically, and it would never be able to fail.
		expect(
			(await companyDetail(db, 'acme.example')).downloads.some((row) =>
				row.slug.startsWith('analytics-erasure-')
			)
		).toBe(true);

		await purgeRequester(db, {
			requesterId: person,
			staffUserId: staffId,
			ip: null,
			storage: noStorage
		});

		const after = await downloads(db, 30);
		const detail = await companyDetail(db, 'acme.example');

		// The event survives: it is the compliance record.
		expect(after.gatedCount).toBe(before.gatedCount);
		// The person does not: they no longer match the domain at all.
		expect(detail.requesters.some((row) => row.id === person)).toBe(false);
		// And their download is no longer attributed to the company.
		expect(detail.downloads.some((row) => row.slug.startsWith('analytics-erasure-'))).toBe(false);
	});
});
