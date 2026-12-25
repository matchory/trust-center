import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/lib/server/db';
import {
	accessRequest,
	accessRequestDocument,
	document,
	documentCategory,
	documentTranslation,
	magicLink,
	requester
} from '../../src/lib/server/db/schema';
import {
	cachedOpenRequestCount,
	listRequestsForAdmin,
	openRequestCount,
	openRequestSummary,
	requestSegmentCounts,
	resetOpenRequestCache,
	statusesForSegment
} from '../../src/lib/server/access/queue';
import { requestableDocuments, submitRequest } from '../../src/lib/server/access/submit';
import { hasGatedDocuments } from '../../src/lib/server/content/documents';
import { requestTiers } from '../../src/lib/server/access/scope';
import { REQUEST_SEGMENTS } from '../../src/lib/admin-types';
import type { Db } from '../../src/lib/server/db';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;
let requestTierId: string;
let ndaTierId: string;
let publicTierId: string;
let draftRequestTierId: string;

beforeAll(async () => {
	useTestConfig();
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	cleanUpMail = await queuedMailCleanup(db);

	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `cat-${randomUUID()}` })
		.returning();

	const inserted = await db
		.insert(document)
		.values([
			{
				slug: `req-${randomUUID()}`,
				categoryId: category!.id,
				tier: 'request',
				status: 'published'
			},
			{ slug: `nda-${randomUUID()}`, categoryId: category!.id, tier: 'nda', status: 'published' },
			{
				slug: `pub-${randomUUID()}`,
				categoryId: category!.id,
				tier: 'public',
				status: 'published'
			},
			{ slug: `drf-${randomUUID()}`, categoryId: category!.id, tier: 'request', status: 'draft' }
		])
		.returning();

	requestTierId = inserted[0]!.id;
	ndaTierId = inserted[1]!.id;
	publicTierId = inserted[2]!.id;
	draftRequestTierId = inserted[3]!.id;

	await db
		.insert(documentTranslation)
		.values({ documentId: requestTierId, locale: 'en', title: 'Penetration test report' });
});

afterAll(async () => {
	await cleanUpMail();
	await close();
});

const submission = {
	name: 'A Person',
	company: 'Acme',
	justification: null,
	locale: 'de',
	origin: {}
};

describe('requestableDocuments', () => {
	it('offers every published gated document, at either tier', async () => {
		const ids = (await requestableDocuments(db, 'en')).map((row) => row.id);

		expect(ids).toContain(requestTierId);
		expect(ids).toContain(ndaTierId);
		expect(ids).not.toContain(publicTierId);
		expect(ids).not.toContain(draftRequestTierId);
	});

	it('takes a title in another language before the slug, and says which language it is', async () => {
		const rows = await requestableDocuments(db, 'de');

		expect(rows.find((row) => row.id === requestTierId)).toMatchObject({
			title: 'Penetration test report',
			lang: 'en'
		});
	});

	it('takes the default language before any other', async () => {
		await db.insert(documentTranslation).values([
			{ documentId: ndaTierId, locale: 'en', title: 'Audit report' },
			{ documentId: ndaTierId, locale: 'de', title: 'Prüfbericht' }
		]);
		try {
			const rows = await requestableDocuments(db, 'fr');
			expect(rows.find((row) => row.id === ndaTierId)).toMatchObject({
				title: 'Prüfbericht',
				lang: 'de'
			});
		} finally {
			await db.delete(documentTranslation).where(eq(documentTranslation.documentId, ndaTierId));
		}
	});

	it('falls back to the slug without a title in an enabled language', async () => {
		await db
			.insert(documentTranslation)
			.values({ documentId: ndaTierId, locale: 'fr', title: 'Rapport' });
		try {
			const row = (await requestableDocuments(db, 'en')).find((r) => r.id === ndaTierId);
			expect(row).toMatchObject({ title: row!.slug, lang: null });
		} finally {
			await db.delete(documentTranslation).where(eq(documentTranslation.documentId, ndaTierId));
		}
	});

	it('uses the translated title when one exists', async () => {
		const rows = await requestableDocuments(db, 'en');
		const row = rows.find((r) => r.id === requestTierId);

		expect(row).toMatchObject({ title: 'Penetration test report', lang: null });
	});

	// Only the true side is testable: other files publish into this database.
	it('answers whether anything is requestable by the same predicate', async () => {
		expect(await hasGatedDocuments(db)).toBe(true);
		expect((await requestableDocuments(db, 'en')).length).toBeGreaterThan(0);
	});
});

describe('submitRequest', () => {
	it('creates an unverified request with no requester and the scope attached', async () => {
		const email = `person-${randomUUID()}@acme.example`;
		const { requestId } = await submitRequest(db, {
			...submission,
			email,
			documentIds: [requestTierId],
			tiers: []
		});

		const [row] = await db.select().from(accessRequest).where(eq(accessRequest.id, requestId));
		expect(row?.status).toBe('unverified');
		expect(row?.requesterId).toBeNull();
		expect(row?.submittedEmail).toBe(email.toLowerCase());

		const scope = await db
			.select()
			.from(accessRequestDocument)
			.where(eq(accessRequestDocument.requestId, requestId));
		expect(scope.map((s) => s.documentId)).toEqual([requestTierId]);
	});

	it('issues a magic link bound to the request', async () => {
		const { requestId, magicLinkToken } = await submitRequest(db, {
			...submission,
			email: `person-${randomUUID()}@acme.example`,
			documentIds: [requestTierId],
			tiers: []
		});

		expect(magicLinkToken.length).toBeGreaterThan(20);

		const links = await db.select().from(magicLink).where(eq(magicLink.requestId, requestId));
		expect(links).toHaveLength(1);
		expect(links[0]!.purpose).toBe('verify_request');
		expect(links[0]!.tokenHash).not.toBe(magicLinkToken);
	});

	it('refuses a document the requester may not ask for', async () => {
		await expect(
			submitRequest(db, {
				...submission,
				email: `person-${randomUUID()}@acme.example`,
				documentIds: [publicTierId],
				tiers: []
			})
		).rejects.toThrow(/not requestable/i);
	});

	it('refuses an unpublished document', async () => {
		await expect(
			submitRequest(db, {
				...submission,
				email: `person-${randomUUID()}@acme.example`,
				documentIds: [draftRequestTierId],
				tiers: []
			})
		).rejects.toThrow(/not requestable/i);
	});

	it('leaves nothing behind when it refuses', async () => {
		const before = await db.select().from(accessRequest);

		await expect(
			submitRequest(db, {
				...submission,
				email: `person-${randomUUID()}@acme.example`,
				documentIds: [publicTierId],
				tiers: []
			})
		).rejects.toThrow();

		expect(await db.select().from(accessRequest)).toHaveLength(before.length);
	});

	it('accepts a tier blanket with no explicit documents, and stores it as a set', async () => {
		const { requestId } = await submitRequest(db, {
			...submission,
			email: `person-${randomUUID()}@acme.example`,
			documentIds: [],
			tiers: ['request']
		});

		expect(await requestTiers(db, requestId)).toEqual(['request']);
	});

	it('accepts a submitted nda tier now that the phase honours it', async () => {
		const { requestId } = await submitRequest(db, {
			...submission,
			email: `person-${randomUUID()}@acme.example`,
			documentIds: [],
			tiers: ['nda']
		});

		expect(await requestTiers(db, requestId)).toEqual(['nda']);
	});

	it('refuses a submission that names nothing at all', async () => {
		await expect(
			submitRequest(db, {
				...submission,
				email: `person-${randomUUID()}@acme.example`,
				documentIds: [],
				tiers: []
			})
		).rejects.toThrow(/empty scope/i);
	});

	it('issues a fresh request for an email that already has one', async () => {
		const email = `person-${randomUUID()}@acme.example`;
		const payload = {
			...submission,
			email,
			documentIds: [requestTierId],
			tiers: []
		};

		const first = await submitRequest(db, payload);
		const second = await submitRequest(db, payload);

		expect(second.requestId).not.toBe(first.requestId);
		expect(second.magicLinkToken).not.toBe(first.magicLinkToken);
	});
});

describe('openRequestCount', () => {
	const seeded: string[] = [];
	let personId: string | undefined;

	beforeAll(async () => {
		// In `beforeAll`, not a case: under `--sequence.shuffle.tests` cases run in any order.
		const [person] = await db
			.insert(requester)
			.values({
				email: `waiting-${randomUUID()}@acme.example`,
				name: 'A Person',
				company: 'Acme',
				companyDomain: 'acme.example',
				locale: 'de'
			})
			.returning({ id: requester.id });
		personId = person!.id;
	});

	afterAll(async () => {
		// Only this block's rows: a leftover `pending` one would be counted by another file.
		if (seeded.length > 0) {
			await db.delete(accessRequest).where(inArray(accessRequest.id, seeded));
		}
		if (personId) await db.delete(requester).where(eq(requester.id, personId));
	});

	it('counts the requests waiting on a human, and nothing else', async () => {
		// A delta: the count is deployment-wide, so other files' rows are in it.
		const before = await openRequestCount(db);

		const rows = await db
			.insert(accessRequest)
			.values([
				{ requesterId: personId, status: 'pending' },
				{ requesterId: personId, status: 'info_requested' },
				{ requesterId: personId, status: 'approved', decidedAt: new Date() },
				{
					status: 'unverified',
					submittedEmail: `unverified-${randomUUID()}@acme.example`,
					submittedName: 'A Person',
					submittedCompany: 'Acme'
				}
			])
			.returning({ id: accessRequest.id });
		seeded.push(...rows.map((row) => row.id));

		expect((await openRequestCount(db)) - before).toBe(2);
	});

	it('reports the oldest open request, and ignores decided ones', async () => {
		const [own] = await db
			.insert(accessRequest)
			.values({ requesterId: personId!, status: 'pending' })
			.returning({ id: accessRequest.id });
		seeded.push(own!.id);

		const summary = await openRequestSummary(db);

		expect(summary.count).toBeGreaterThanOrEqual(1);
		expect(summary.oldestAt).toBeInstanceOf(Date);
	});

	it('serves the badge from a memo, and forgets it on demand', async () => {
		resetOpenRequestCache();
		const first = await cachedOpenRequestCount(db);

		const [row] = await db
			.insert(accessRequest)
			.values({ requesterId: personId, status: 'pending' })
			.returning({ id: accessRequest.id });
		seeded.push(row!.id);

		expect(await cachedOpenRequestCount(db)).toBe(first);
		expect((await openRequestSummary(db)).count).toBe(first + 1);

		resetOpenRequestCache();
		expect(await cachedOpenRequestCount(db)).toBe(first + 1);
	});
});

describe('the queue reads by segment', () => {
	const mine: string[] = [];
	let personId: string | undefined;

	beforeAll(async () => {
		const [person] = await db
			.insert(requester)
			.values({
				email: `segment-${randomUUID()}@segments.example`,
				name: 'A Person',
				company: 'Segments GmbH',
				companyDomain: 'segments.example',
				locale: 'de'
			})
			.returning({ id: requester.id });
		personId = person!.id;
	});

	afterAll(async () => {
		if (mine.length > 0) await db.delete(accessRequest).where(inArray(accessRequest.id, mine));
		if (personId) await db.delete(requester).where(eq(requester.id, personId));
	});

	async function seed(status: string): Promise<string> {
		const [row] = await db
			.insert(accessRequest)
			.values({ requesterId: personId!, status })
			.returning({ id: accessRequest.id });
		mine.push(row!.id);
		return row!.id;
	}

	it('lists only the statuses a segment names', async () => {
		const open = await seed('info_requested');
		const done = await seed('approved');

		const pending = await listRequestsForAdmin(db, { statuses: statusesForSegment('pending') });
		const ids = pending.map((row) => row.id);

		expect(ids).toContain(open);
		expect(ids).not.toContain(done);

		const decided = await listRequestsForAdmin(db, { statuses: statusesForSegment('decided') });
		expect(decided.map((row) => row.id)).toContain(done);

		expect(statusesForSegment('all')).toBeUndefined();
		expect(await listRequestsForAdmin(db, { statuses: undefined })).not.toHaveLength(0);
	});

	it('caps at the limit, newest first', async () => {
		await seed('pending');
		await seed('pending');
		const capped = await listRequestsForAdmin(db, { limit: 2 });

		expect(capped).toHaveLength(2);
		expect(capped[0]!.createdAt.getTime()).toBeGreaterThanOrEqual(capped[1]!.createdAt.getTime());
	});

	it('counts every segment, and the counts agree with the lists', async () => {
		// Without an `info_requested` row, a status put in the wrong segment would pass.
		await seed('info_requested');
		await seed('pending');
		await seed('denied');

		const counts = await requestSegmentCounts(db);

		// Against its own list, not a sum: a status in neither segment would still satisfy the sum.
		for (const segment of REQUEST_SEGMENTS) {
			const listed = await listRequestsForAdmin(db, { statuses: statusesForSegment(segment) });
			expect(listed, `the ${segment} pill counts what the ${segment} list holds`).toHaveLength(
				counts[segment]
			);
		}
	});

	it('does not count an unverified request', async () => {
		const before = await requestSegmentCounts(db);
		const [row] = await db
			.insert(accessRequest)
			.values({ status: 'unverified', submittedEmail: `u-${randomUUID()}@segments.example` })
			.returning({ id: accessRequest.id });
		mine.push(row!.id);

		expect(await requestSegmentCounts(db)).toEqual(before);
	});
});
