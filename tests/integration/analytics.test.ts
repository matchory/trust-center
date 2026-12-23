import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { closeErasedRequests } from '../../src/lib/server/access/erasure';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantGroup,
	accessGrantTier,
	accessGroup,
	accessGroupTranslation,
	accessRequest,
	accessRequestDocument,
	auditEvent,
	document,
	documentCategory,
	documentTranslation,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateTranslation,
	ndaTemplateVersion,
	requester
} from '../../src/lib/server/db/schema';
import {
	activity,
	downloads,
	funnel,
	demand,
	windowStart,
	companies,
	companyDetail
} from '../../src/lib/server/analytics';
import { recordEvent } from '../../src/lib/server/audit';
import { seedStaff } from '../setup/fixtures';
import { createLocalStorage } from '../../src/lib/server/storage/local';
import { purgeRequester } from '../../src/lib/server/purge';

const noStorage = createLocalStorage('./data/storage');

let db: Db;
let close: () => Promise<void>;
const createdDocumentIds: string[] = [];
const createdCategoryIds: string[] = [];
const createdRequestIds: string[] = [];
const createdRequesterIds: string[] = [];
const createdGroupIds: string[] = [];
const createdTemplateIds: string[] = [];
const marker = randomUUID();

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	Object.assign(process.env, {
		DATABASE_URL: url,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
	({ db, close } = createDb(url));
});

afterAll(async () => {
	// Children before parents. The download events stay: `audit_event` refuses DELETE.
	await db
		.delete(accessRequestDocument)
		.where(inArray(accessRequestDocument.requestId, createdRequestIds));
	await db.delete(accessRequest).where(inArray(accessRequest.id, createdRequestIds));
	// Cascades grants and acceptances, whose RESTRICT references would block the group and version deletes.
	await db.delete(requester).where(inArray(requester.id, createdRequesterIds));
	await db.delete(document).where(inArray(document.id, createdDocumentIds));
	await db.delete(documentCategory).where(inArray(documentCategory.id, createdCategoryIds));
	await db.delete(accessGroup).where(inArray(accessGroup.id, createdGroupIds));
	await db
		.delete(ndaTemplateVersion)
		.where(inArray(ndaTemplateVersion.templateId, createdTemplateIds));
	await db.delete(ndaTemplate).where(inArray(ndaTemplate.id, createdTemplateIds));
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
	// `access_request_verification_check`: unverified has an email and no requester, any other the reverse.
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

async function seedGroup(slug: string): Promise<string> {
	const [row] = await db
		.insert(accessGroup)
		.values({ slug, position: 0 })
		.returning({ id: accessGroup.id });
	createdGroupIds.push(row!.id);
	return row!.id;
}

async function seedTemplateVersion(
	slug: string,
	version: number
): Promise<{ templateId: string; versionId: string }> {
	const [template] = await db
		.insert(ndaTemplate)
		.values({ slug })
		.returning({ id: ndaTemplate.id });
	createdTemplateIds.push(template!.id);

	const [row] = await db
		.insert(ndaTemplateVersion)
		.values({ templateId: template!.id, version, effectiveFrom: new Date() })
		.returning({ id: ndaTemplateVersion.id });
	return { templateId: template!.id, versionId: row!.id };
}

// `access_grant_inert_check` requires `expiresAt` or `acceptanceDueAt`.
async function seedGrant(
	requesterId: string,
	scope: { tiers?: string[]; groupIds?: string[]; documentIds?: string[] } = {}
): Promise<string> {
	const [row] = await db
		.insert(accessGrant)
		.values({
			requesterId,
			termDays: 90,
			expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)
		})
		.returning({ id: accessGrant.id });
	const grantId = row!.id;

	if (scope.tiers?.length) {
		await db.insert(accessGrantTier).values(scope.tiers.map((tier) => ({ grantId, tier })));
	}
	if (scope.groupIds?.length) {
		await db
			.insert(accessGrantGroup)
			.values(scope.groupIds.map((groupId) => ({ grantId, groupId })));
	}
	if (scope.documentIds?.length) {
		await db
			.insert(accessGrantDocument)
			.values(scope.documentIds.map((documentId) => ({ grantId, documentId })));
	}
	return grantId;
}

async function seedAcceptance(
	requesterId: string,
	versionId: string,
	sha256: string
): Promise<string> {
	const [row] = await db
		.insert(ndaAcceptance)
		.values({
			requesterId,
			versionId,
			typedName: 'A Person',
			email: `analytics-${randomUUID()}@acme.example`,
			company: 'Acme GmbH',
			companyDomain: 'acme.example',
			templateSha256: sha256
		})
		.returning({ id: ndaAcceptance.id });
	return row!.id;
}

async function seedDownload(
	documentId: string,
	tier: string,
	extra: { at?: Date; actorId?: string } = {}
) {
	await db.insert(auditEvent).values({
		at: extra.at,
		actorType: 'requester',
		actorId: extra.actorId ?? null,
		action: 'document.downloaded',
		subjectType: 'document_file',
		subjectId: randomUUID(),
		meta: { documentId, tier, watermarked: tier !== 'public', marker }
	});
}

describe('downloads', () => {
	// Deltas and relative order only: other files' downloads are in the totals and in `top`.
	it('splits public from gated and ranks documents, inside the window', async () => {
		const publicDoc = await seedDocument(`analytics-public-${randomUUID()}`);
		const gatedDoc = await seedDocument(`analytics-gated-${randomUUID()}`);
		const inside = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);

		const before = await downloads(db, 30);
		await seedDownload(publicDoc, 'public', { at: inside });
		await seedDownload(publicDoc, 'public', { at: inside });
		await seedDownload(gatedDoc, 'request', { at: inside });
		const after = await downloads(db, 30);

		expect(after.publicCount).toBe(before.publicCount + 2);
		expect(after.gatedCount).toBe(before.gatedCount + 1);
		const counts = after.top.map((entry) => entry.count);
		expect(counts.length).toBeGreaterThanOrEqual(2);
		expect(counts).toEqual([...counts].sort((a, b) => b - a));
	});

	// A count delta: absence from `top` (LIMIT 10) would pass once ten other documents rank above it.
	it('excludes an event one second outside the window', async () => {
		const doc = await seedDocument(`analytics-old-${randomUUID()}`);
		const outside = new Date(windowStart(7).getTime() - 1000);

		const before = await downloads(db, 7);
		await seedDownload(doc, 'public', { at: outside });
		const after = await downloads(db, 7);

		expect(after.publicCount).toBe(before.publicCount);
	});
});

describe('activity', () => {
	it('counts a download in the bucket of today, with a bucket for every day of the window', async () => {
		const now = new Date();
		const before = await activity(db, 7, now);
		await recordEvent(db, {
			action: 'document.downloaded',
			actor: { type: 'system', id: null },
			subjectType: 'document',
			subjectId: randomUUID(),
			meta: { tier: 'public' }
		});
		const after = await activity(db, 7, new Date());

		const today = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
		expect(after.downloads).toHaveLength(8);
		expect(after.requests.map((bucket) => bucket.start)).toEqual(
			after.downloads.map((bucket) => bucket.start)
		);
		expect(after.downloads.at(-1)!.start).toBe(today);
		expect(after.downloads.at(-1)!.count).toBeGreaterThan(before.downloads.at(-1)!.count);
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
		expect(result.verified).toBeGreaterThanOrEqual(2);
		expect(result.approved).toBeGreaterThanOrEqual(1);
		expect(result.denied).toBeGreaterThanOrEqual(1);
	});

	it('does not count the request an erasure closed as denied', async () => {
		const person = await seedRequester();
		await seedRequest(person, 'pending');
		await seedRequest(person, 'denied');
		const before = await funnel(db, 30);

		await db.update(requester).set({ purgedAt: new Date() }).where(eq(requester.id, person));
		await closeErasedRequests(db, {
			requesterId: person,
			staffUserId: await seedStaff(db),
			ip: null
		});

		expect(await funnel(db, 30)).toEqual(before);
	});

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

	it('attributes a download to the requester who made it', async () => {
		const person = await seedRequester();
		const doc = await seedDocument(`analytics-attributed-${randomUUID()}`);

		await seedDownload(doc, 'request', { actorId: person });

		const detail = await companyDetail(db, 'acme.example');
		const row = detail.downloads.find((entry) => entry.slug.startsWith('analytics-attributed-'));

		expect(row?.requesterId).toBe(person);
		expect(row?.requesterName).toBe('A Person');
	});

	it('keeps a download whose document was deleted afterwards, named by its id', async () => {
		const person = await seedRequester();
		const doc = await seedDocument(`analytics-deleted-${randomUUID()}`);

		await seedDownload(doc, 'request', { actorId: person });

		await db.delete(document).where(eq(document.id, doc));

		const detail = await companyDetail(db, 'acme.example');
		const row = detail.downloads.find((entry) => entry.slug.endsWith(doc));

		expect(row?.slug).toBe(`deleted document ${doc}`);
		expect(row?.requesterName).toBe('A Person');
	});

	it('drops an erased requester from the company but keeps their downloads in the ledger', async () => {
		const person = await seedRequester();
		const doc = await seedDocument(`analytics-erasure-${randomUUID()}`);
		const staffId = await seedStaff(db);

		await seedDownload(doc, 'request', { actorId: person });

		const before = await downloads(db, 30);
		expect((await companyDetail(db, 'acme.example')).requesters.some((r) => r.id === person)).toBe(
			true
		);
		// The baseline: without it an always empty `downloads` would pass the check after the purge.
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

		expect(after.gatedCount).toBe(before.gatedCount);
		expect(detail.requesters.some((row) => row.id === person)).toBe(false);
		expect(detail.downloads.some((row) => row.slug.startsWith('analytics-erasure-'))).toBe(false);
	});

	it('carries all three of a grant’s scope sets, groups named by slug', async () => {
		const person = await seedRequester();
		const groupSlug = `analytics-grp-${randomUUID()}`;
		const groupId = await seedGroup(groupSlug);
		const docA = await seedDocument(`analytics-scope-a-${randomUUID()}`);
		const docB = await seedDocument(`analytics-scope-b-${randomUUID()}`);

		const grantId = await seedGrant(person, {
			tiers: ['request'],
			groupIds: [groupId],
			documentIds: [docA, docB]
		});

		const detail = await companyDetail(db, 'acme.example');
		const grant = detail.grants.find((row) => row.id === grantId);

		expect(grant).toBeDefined();
		expect(grant!.tiers).toEqual(['request']);
		expect(grant!.groupSlugs).toEqual([groupSlug]);
		expect(grant!.documentCount).toBe(2);
	});

	it('names documents, groups and agreements by their default-locale name', async () => {
		const person = await seedRequester();
		const docSlug = `analytics-named-${randomUUID()}`;
		const docId = await seedDocument(docSlug);
		const title = `Sicherheitskonzept ${randomUUID().slice(0, 8)}`;
		await db.insert(documentTranslation).values([
			{ documentId: docId, locale: 'de', title },
			{ documentId: docId, locale: 'en', title: `${title} (en)` }
		]);
		const groupId = await seedGroup(`analytics-named-grp-${randomUUID()}`);
		const groupName = `Kunden ${randomUUID().slice(0, 8)}`;
		await db.insert(accessGroupTranslation).values({ groupId, locale: 'de', name: groupName });
		const { templateId, versionId } = await seedTemplateVersion(
			`analytics-named-tpl-${randomUUID()}`,
			1
		);
		const templateName = `Vertraulichkeit ${randomUUID().slice(0, 8)}`;
		await db
			.insert(ndaTemplateTranslation)
			.values({ templateId, locale: 'de', name: templateName });
		await seedAcceptance(person, versionId, randomUUID().replace(/-/g, '').repeat(2));
		const grantId = await seedGrant(person, { groupIds: [groupId] });
		const request = await seedRequest(person, 'pending');
		await db.insert(accessRequestDocument).values({ requestId: request, documentId: docId });

		const asked = await demand(db, 30);
		expect(asked.find((row) => row.slug === docSlug)?.requests).toBe(1);
		const detail = await companyDetail(db, 'acme.example');
		expect(detail.grants.find((row) => row.id === grantId)?.groupSlugs).toEqual([groupName]);
		expect(detail.acceptances.map((row) => row.templateSlug)).toContain(templateName);
	});

	it('carries an acceptance with its template, version and hash', async () => {
		const person = await seedRequester();
		const slug = `analytics-tpl-${randomUUID()}`;
		const { versionId } = await seedTemplateVersion(slug, 3);
		const sha = randomUUID().replace(/-/g, '').repeat(2);
		const acceptanceId = await seedAcceptance(person, versionId, sha);

		const detail = await companyDetail(db, 'acme.example');
		const acceptance = detail.acceptances.find((row) => row.id === acceptanceId);

		expect(acceptance).toBeDefined();
		expect(acceptance!.templateSlug).toBe(slug);
		expect(acceptance!.version).toBe(3);
		expect(acceptance!.templateSha256).toBe(sha);
		expect(acceptance!.typedName).toBe('A Person');
	});

	// A purge blanks `requester.company_domain` but keeps `nda_acceptance.company_domain` as evidence,
	// so a report filtered by the latter would name an erased person.
	it('drops an erased requester’s acceptance from the report while the record survives', async () => {
		const person = await seedRequester();
		const staffId = await seedStaff(db);
		const { versionId } = await seedTemplateVersion(`analytics-tpl-${randomUUID()}`, 1);
		const acceptanceId = await seedAcceptance(person, versionId, 'b'.repeat(64));

		expect(
			(await companyDetail(db, 'acme.example')).acceptances.some((row) => row.id === acceptanceId)
		).toBe(true);

		await purgeRequester(db, {
			requesterId: person,
			staffUserId: staffId,
			ip: null,
			storage: noStorage
		});

		const [surviving] = await db
			.select({ domain: ndaAcceptance.companyDomain, typedName: ndaAcceptance.typedName })
			.from(ndaAcceptance)
			.where(eq(ndaAcceptance.id, acceptanceId));

		expect(surviving?.domain).toBe('acme.example');
		expect(surviving?.typedName).toBe('A Person');

		const detail = await companyDetail(db, 'acme.example');
		expect(detail.acceptances.some((row) => row.id === acceptanceId)).toBe(false);
	});
});
