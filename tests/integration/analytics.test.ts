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
	arrivals,
	decisions,
	downloads,
	funnel,
	demand,
	grantFlow,
	headline,
	previousScope,
	resolveScope,
	windowStart,
	companies,
	companyDetail
} from '../../src/lib/server/analytics';
import { recordEvent } from '../../src/lib/server/audit';
import { sweepUnverifiedRequests } from '../../src/lib/server/jobs';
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

const win = (days: number, now = new Date()) =>
	resolveScope(db, { window: days, timezone: 'UTC' }, now);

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
	// Relative order only: other files' downloads are in the ranking too.
	it('ranks documents by their downloads inside the window', async () => {
		const first = `analytics-first-${randomUUID()}`;
		const second = `analytics-second-${randomUUID()}`;
		const firstDoc = await seedDocument(first);
		const secondDoc = await seedDocument(second);
		const inside = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
		const outside = new Date(windowStart(7).getTime() - 1000);

		await seedDownload(firstDoc, 'public', { at: inside });
		await seedDownload(firstDoc, 'public', { at: inside });
		await seedDownload(secondDoc, 'request', { at: inside });
		await seedDownload(secondDoc, 'request', { at: outside });
		await seedDownload(secondDoc, 'request', { at: outside });

		const top = await downloads(db, await win(7));
		const counts = top.map((entry) => entry.count);
		expect(counts).toEqual([...counts].sort((a, b) => b - a));
		// Both or neither: ten other documents may rank above them.
		const mine = top.filter((entry) => entry.slug === first || entry.slug === second);
		if (mine.length === 2) {
			expect(mine).toEqual([
				{ documentId: firstDoc, slug: first, title: null, count: 2 },
				{ documentId: secondDoc, slug: second, title: null, count: 1 }
			]);
		}
	});
});

describe('activity', () => {
	const sum = <T>(rows: T[], value: (row: T) => number) =>
		rows.reduce((total, row) => total + value(row), 0);

	it('counts a download in the bucket of today, with a bucket for every day of the window', async () => {
		const now = new Date();
		const before = await activity(db, await win(7, now));
		await recordEvent(db, {
			action: 'document.downloaded',
			actor: { type: 'system', id: null },
			subjectType: 'document',
			subjectId: randomUUID(),
			meta: { tier: 'public' }
		});
		const after = await activity(db, await win(7));

		const today = now.toISOString().slice(0, 10);
		expect(after.unit).toBe('day');
		expect(after.downloads).toHaveLength(8);
		expect(after.requests.map((bucket) => bucket.start)).toEqual(
			after.downloads.map((bucket) => bucket.start)
		);
		expect(after.downloads.at(-1)!.start).toBe(today);
		expect(after.downloads.at(-1)!.public).toBe(before.downloads.at(-1)!.public + 1);
		expect(after.downloads.at(-1)!.gated).toBe(before.downloads.at(-1)!.gated);
	});

	it('splits public downloads from gated ones, and leaves out one a second too old', async () => {
		const doc = await seedDocument(`analytics-split-${randomUUID()}`);
		const inside = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
		const outside = new Date(windowStart(7).getTime() - 1000);

		const before = await activity(db, await win(7));
		await seedDownload(doc, 'public', { at: inside });
		await seedDownload(doc, 'public', { at: inside });
		await seedDownload(doc, 'request', { at: inside });
		await seedDownload(doc, 'nda', { at: outside });
		const after = await activity(db, await win(7));

		expect(sum(after.downloads, (row) => row.public)).toBe(
			sum(before.downloads, (row) => row.public) + 2
		);
		expect(sum(after.downloads, (row) => row.gated)).toBe(
			sum(before.downloads, (row) => row.gated) + 1
		);
	});

	it('splits requests by outcome, and buckets ninety days by week', async () => {
		const person = await seedRequester();
		const before = await activity(db, await win(90));
		await seedRequest(person, 'pending');
		await seedRequest(person, 'unverified');
		await seedRequest(person, 'approved');
		await seedRequest(person, 'denied');
		const after = await activity(db, await win(90));

		expect(after.unit).toBe('week');
		expect(after.requests.length).toBeLessThanOrEqual(14);
		expect(after.requests.at(-1)).toEqual({
			start: before.requests.at(-1)!.start,
			approved: before.requests.at(-1)!.approved + 1,
			denied: before.requests.at(-1)!.denied + 1,
			open: before.requests.at(-1)!.open + 2
		});
	});

	it('counts the request an erasure closed as undecided, not as denied', async () => {
		const person = await seedRequester();
		await seedRequest(person, 'pending');
		await seedRequest(person, 'denied');
		const before = await activity(db, await win(7));
		const decided = (await headline(db, await win(7))).decided;

		await db.update(requester).set({ purgedAt: new Date() }).where(eq(requester.id, person));
		await closeErasedRequests(db, {
			requesterId: person,
			staffUserId: await seedStaff(db),
			ip: null
		});

		expect(await activity(db, await win(7))).toEqual(before);
		expect((await headline(db, await win(7))).decided).toBe(decided);
	});
});

describe('headline', () => {
	const DAY = 24 * 60 * 60 * 1000;

	it('counts the window and the window before it apart', async () => {
		const person = await seedRequester();
		const doc = await seedDocument(`analytics-headline-${randomUUID()}`);
		const both = async () => {
			const scope = await win(7);
			return {
				current: await headline(db, scope),
				previous: await headline(db, await previousScope(db, scope))
			};
		};
		const before = await both();

		const recent = await seedRequest(person, 'approved');
		const earlier = await seedRequest(person, 'denied');
		const ancient = await seedRequest(person, 'approved');
		await db
			.update(accessRequest)
			.set({ createdAt: new Date(Date.now() - 10 * DAY) })
			.where(eq(accessRequest.id, earlier));
		await db
			.update(accessRequest)
			.set({ createdAt: new Date(Date.now() - 15 * DAY) })
			.where(eq(accessRequest.id, ancient));
		await seedRequest(person, 'pending');
		await seedDownload(doc, 'public', { at: new Date(Date.now() - DAY) });
		await seedDownload(doc, 'public', { at: new Date(Date.now() - 10 * DAY) });
		expect(recent).toBeTruthy();

		const after = await both();
		expect(after.current).toMatchObject({
			requests: before.current.requests + 2,
			decided: before.current.decided + 1,
			approved: before.current.approved + 1,
			downloads: before.current.downloads + 1
		});
		expect(after.previous).toMatchObject({
			requests: before.previous.requests + 1,
			decided: before.previous.decided + 1,
			approved: before.previous.approved,
			downloads: before.previous.downloads + 1
		});
	});
});

describe('funnel', () => {
	it('counts requests by status inside the window', async () => {
		const person = await seedRequester();
		const before = await funnel(db, await win(30));
		await seedRequest(person, 'pending');
		await seedRequest(person, 'approved');
		await seedRequest(person, 'denied');

		expect(await funnel(db, await win(30))).toEqual({
			submitted: before.submitted + 3,
			verified: before.verified! + 3,
			approved: before.approved + 1,
			downloaded: before.downloaded
		});
	});

	it('does not count an unverified request as verified', async () => {
		const person = await seedRequester();
		const before = await funnel(db, await win(30));

		await seedRequest(person, 'unverified');

		const after = await funnel(db, await win(30));
		expect(after.submitted).toBe(before.submitted + 1);
		expect(after.verified).toBe(before.verified);
	});

	it('still counts a request as submitted once the sweep deleted it, except under a filter', async () => {
		const range = { from: '2019-05-06', to: '2019-05-07', timezone: 'UTC' };
		const submittedAt = new Date('2019-05-06T12:00:00Z');
		const read = async (filter = {}) => funnel(db, await resolveScope(db, { ...range, ...filter }));
		const before = await read();

		const id = await seedRequest('', 'unverified');
		await db.update(accessRequest).set({ createdAt: submittedAt }).where(eq(accessRequest.id, id));
		await db.insert(auditEvent).values({
			at: submittedAt,
			actorType: 'system',
			action: 'access_request.submitted',
			subjectType: 'access_request',
			subjectId: id,
			meta: { documentCount: 0, tiers: ['nda'] }
		});
		const waiting = { ...before, submitted: before.submitted + 1 };
		expect(await read()).toEqual(waiting);

		await sweepUnverifiedRequests(db, 30);

		expect(await db.select().from(accessRequest).where(eq(accessRequest.id, id))).toEqual([]);
		expect(await read()).toEqual(waiting);
		expect(await read({ tier: 'nda' })).toMatchObject({ submitted: 0, verified: null });
	});

	it('counts an approved request once its requester downloads a gated document afterwards', async () => {
		const person = await seedRequester();
		const doc = await seedDocument(`analytics-funnel-${randomUUID()}`);
		const request = await seedRequest(person, 'approved');
		const decidedAt = new Date(Date.now() - 60 * 60 * 1000);
		await db.update(accessRequest).set({ decidedAt }).where(eq(accessRequest.id, request));
		const before = await funnel(db, await win(30));

		await seedDownload(doc, 'public', { actorId: person });
		await seedDownload(doc, 'request', {
			actorId: person,
			at: new Date(decidedAt.getTime() - 1000)
		});
		expect(await funnel(db, await win(30))).toEqual(before);

		await seedDownload(doc, 'request', { actorId: person });
		expect(await funnel(db, await win(30))).toEqual({
			...before,
			downloaded: before.downloaded + 1
		});
	});
});

describe('decisions', () => {
	it('bins the wait from submission and tells a rule from a person', async () => {
		const person = await seedRequester();
		const staffId = await seedStaff(db);
		const before = await decisions(db, await win(30));
		const decide = async (waitedSeconds: number, decidedByStaffId: string | null) => {
			const id = await seedRequest(person, 'approved');
			const createdAt = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
			await db
				.update(accessRequest)
				.set({
					createdAt,
					decidedAt: new Date(createdAt.getTime() + waitedSeconds * 1000),
					decidedByStaffId
				})
				.where(eq(accessRequest.id, id));
		};

		await decide(30, null);
		await decide(3600, staffId);
		await decide(2 * 86_400, staffId);
		await decide(8 * 86_400, staffId);
		await seedRequest(person, 'pending');

		const after = await decisions(db, await win(30));
		expect(after.bins.map((count, bin) => count - before.bins[bin]!)).toEqual([1, 1, 0, 1, 0, 1]);
		expect(after.byRule).toBe(before.byRule + 1);
		expect(after.byStaff).toBe(before.byStaff + 3);
	});
});

describe('arrivals', () => {
	it('places a request at its UTC weekday, Monday first, and hour', async () => {
		const person = await seedRequester();
		const id = await seedRequest(person, 'pending');
		// The most recent Sunday, 23:00 UTC, which is Monday already east of Greenwich.
		const sunday = new Date();
		sunday.setUTCDate(sunday.getUTCDate() - ((sunday.getUTCDay() + 6) % 7) - 1);
		sunday.setUTCHours(23, 30, 0, 0);
		const before = await arrivals(db, await win(30));

		await db.update(accessRequest).set({ createdAt: sunday }).where(eq(accessRequest.id, id));

		const after = await arrivals(db, await win(30));
		expect(after).toHaveLength(7);
		expect(after.every((row) => row.length === 24)).toBe(true);
		expect(after[6]![23]).toBe(before[6]![23]! + 1);
	});
});

describe('grantFlow', () => {
	const total = (flow: Awaited<ReturnType<typeof grantFlow>>) =>
		flow.buckets.reduce(
			(sum, bucket) => ({
				started: sum.started + bucket.started,
				ended: sum.ended + bucket.ended
			}),
			{ started: 0, ended: 0 }
		);

	it('counts a grant where it began, and where it was revoked or lapsed', async () => {
		const person = await seedRequester();
		const DAY = 24 * 60 * 60 * 1000;
		const before = total(await grantFlow(db, await win(7)));

		const live = await seedGrant(person);
		const revoked = await seedGrant(person);
		const lapsed = await seedGrant(person);
		const old = await seedGrant(person);
		await db
			.update(accessGrant)
			.set({ revokedAt: new Date(Date.now() - DAY) })
			.where(eq(accessGrant.id, revoked));
		await db
			.update(accessGrant)
			.set({ grantedAt: new Date(Date.now() - 30 * DAY), expiresAt: new Date(Date.now() - DAY) })
			.where(eq(accessGrant.id, lapsed));
		await db
			.update(accessGrant)
			.set({
				grantedAt: new Date(Date.now() - 60 * DAY),
				expiresAt: new Date(Date.now() - DAY),
				revokedAt: new Date(Date.now() - 20 * DAY)
			})
			.where(eq(accessGrant.id, old));
		expect(live).toBeTruthy();

		const flow = await grantFlow(db, await win(7));
		expect(flow.buckets).toHaveLength(8);
		expect(total(flow)).toEqual({ started: before.started + 2, ended: before.ended + 2 });
	});

	it('leaves out access that never began, and dates a held-up grant by its start', async () => {
		const person = await seedRequester();
		const DAY = 24 * 60 * 60 * 1000;
		const before = await grantFlow(db, await win(30));

		const waiting = await seedGrant(person);
		const withdrawn = await seedGrant(person);
		const accepted = await seedGrant(person);
		const inert = { expiresAt: null, acceptanceDueAt: new Date(Date.now() + DAY) };
		await db.update(accessGrant).set(inert).where(eq(accessGrant.id, waiting));
		await db
			.update(accessGrant)
			.set({ ...inert, revokedAt: new Date() })
			.where(eq(accessGrant.id, withdrawn));
		await db
			.update(accessGrant)
			.set({ grantedAt: new Date(Date.now() - 10 * DAY) })
			.where(eq(accessGrant.id, accepted));

		const flow = await grantFlow(db, await win(30));
		expect(total(flow)).toEqual({
			started: total(before).started + 1,
			ended: total(before).ended
		});
		expect(flow.buckets.at(-1)!.started).toBe(before.buckets.at(-1)!.started + 1);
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

		const result = await demand(db, await win(30));
		const entry = result.find((row) => row.documentId === wanted);
		expect(entry?.count).toBe(2);
	});
});

describe('companies', () => {
	it('ranks by activity within the window', async () => {
		const person = await seedRequester();
		await seedRequest(person, 'pending');

		const result = await companies(db, await win(30));
		const entry = result.find((row) => row.domain === 'acme.example');
		expect(entry?.requests).toBeGreaterThanOrEqual(1);
	});
});

describe('companyDetail', () => {
	const gatedDownloads = async () =>
		(await activity(db, await win(30))).downloads.reduce((total, row) => total + row.gated, 0);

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

		const before = await gatedDownloads();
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

		const detail = await companyDetail(db, 'acme.example');

		expect(await gatedDownloads()).toBe(before);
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

		const asked = await demand(db, await win(30));
		expect(asked.find((row) => row.slug === docSlug)?.count).toBe(1);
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
