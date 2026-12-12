import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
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
const createdGroupIds: string[] = [];
const createdTemplateIds: string[] = [];
const marker = randomUUID();

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	// Analytics names documents and groups by their default-locale name, which
	// is configuration (`getConfig().defaultLocale`).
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
	// Deleting the requesters cascades their grants (and with them every
	// access_grant_tier / _group / _document row) and their acceptances, which is
	// what lets the group and template rows below go at all: access_grant_group
	// references access_group under RESTRICT, and nda_acceptance references
	// nda_template_version under RESTRICT. Enumerated before writing rather than
	// discovered one failure at a time (CLAUDE.md).
	await db.delete(requester).where(inArray(requester.id, createdRequesterIds));
	await db.delete(document).where(inArray(document.id, createdDocumentIds));
	await db.delete(documentCategory).where(inArray(documentCategory.id, createdCategoryIds));
	await db.delete(accessGroup).where(inArray(accessGroup.id, createdGroupIds));
	// Versions before templates, and both scoped: `nda-templates.test.ts` still
	// sweeps these two tables wholesale (backlog NDA-TEMPLATES-SWEEP), and a
	// version left behind here would make that file's delete fail on the
	// RESTRICT rather than this one.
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

async function seedGroup(slug: string): Promise<string> {
	const [row] = await db
		.insert(accessGroup)
		.values({ slug, position: 0 })
		.returning({ id: accessGroup.id });
	createdGroupIds.push(row!.id);
	return row!.id;
}

/** A published template with one version — the shape an acceptance references. */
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

/**
 * A grant with its three scope sets. `expiresAt` is set rather than left null
 * because `access_grant_inert_check` requires one of the two, and a live grant
 * is the case these scope assertions are about.
 */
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
			// Denormalized at acceptance time and never blanked by a purge, which
			// is the whole point of the erasure case below.
			companyDomain: 'acme.example',
			templateSha256: sha256
		})
		.returning({ id: ndaAcceptance.id });
	return row!.id;
}

/**
 * A `document.downloaded` event, shaped exactly as `delivery/serve.ts` writes
 * one. `at` defaults to now and `actorId` to null, which is what the window
 * cases and the attribution cases respectively need — spelling the row out at
 * a call site meant the `meta` key set was written four times in this file.
 */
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
	// A delta, like the case below: the totals and `top` span every file's
	// downloads in the shared database. Whether this file's two documents reach
	// `top`'s ten is up to the other files, so the ranking is asserted as an
	// order over whatever `top` holds, which is never fewer than these two.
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
		await seedDownload(doc, 'public', { at: outside });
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

		await seedDownload(doc, 'request', { actorId: person });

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

		await seedDownload(doc, 'request', { actorId: person });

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

		await seedDownload(doc, 'request', { actorId: person });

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

	// Design §4: "each access grant, with its scope". All three sets on one
	// grant, because `access.ts` is explicit that none implies another — a query
	// that read only tiers would pass a fixture carrying only tiers.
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
		// The slug, not the uuid: an auditor can read one and not the other.
		expect(grant!.groupSlugs).toEqual([groupSlug]);
		expect(grant!.documentCount).toBe(2);
	});

	// A person reads things by name, not slug (12 Dec 2026). The report has no
	// reader's locale, so it takes the default one (`de` here).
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
		// The ranking keys on the slug, which a title is not unique enough to be;
		// the insights page names it from there.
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

	/**
	 * The reason `companyDetail` filters acceptances by requester id and not by
	 * `nda_acceptance.company_domain`, proved rather than argued.
	 *
	 * That column exists, is indexed, and is the obvious filter — and it is a
	 * trap. `purgeRequester` blanks `requester.company_domain` but deliberately
	 * leaves `nda_acceptance`'s identity columns standing (Art. 17(3)(e), stated
	 * in purge.ts), `company_domain` among them. So the acceptance row still says
	 * `acme.example` after the purge, and a domain-keyed query would put an
	 * erased person's typed name into the one document spec §4.1 promises they
	 * are absent from.
	 *
	 * The assertion that the row survives is what makes the other one mean
	 * something: without it this passes identically against an implementation
	 * that simply deleted the acceptance, which is the behaviour purge.ts
	 * explicitly refuses.
	 */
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

		// The record is retained in full, domain column included — this is what
		// makes a domain-keyed filter a leak rather than a style preference.
		expect(surviving?.domain).toBe('acme.example');
		expect(surviving?.typedName).toBe('A Person');

		// And it is absent from the report all the same.
		const detail = await companyDetail(db, 'acme.example');
		expect(detail.acceptances.some((row) => row.id === acceptanceId)).toBe(false);
	});
});
