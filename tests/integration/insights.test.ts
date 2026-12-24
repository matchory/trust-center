import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InsightQuery } from '../../src/lib/insights';
import { createApiClient, deleteApiClients } from '../helpers/api-client';
import { caught, dbModules, inConsole, opsModules, trackPeople } from '../helpers/ops';

const people = trackPeople();
const tag = randomUUID().slice(0, 8);
const DOMAIN = `ins-${tag}.example`;
const WILD = `wild-${tag}.example`;
const LABEL = `ins-${tag}`;
const LABEL_WILD = `ins-wild-${tag}`;

const WEEK = { from: '2021-03-01', to: '2021-03-07' };
const at = (iso: string) => new Date(iso);

let approver: string;
let doc: string;
let other: string;
const requesters: string[] = [];
const requests: Record<string, string> = {};
const documents: string[] = [];
const categories: string[] = [];
const labels: string[] = [];
const clients: string[] = [];

beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
	const { db, schema } = await dbModules();
	approver = await people.person();

	const person = async (domain: string) => {
		const [row] = await db
			.insert(schema.requester)
			.values({
				email: `p-${randomUUID()}@${domain}`,
				name: 'A Person',
				company: 'A Company',
				companyDomain: domain,
				locale: 'en'
			})
			.returning({ id: schema.requester.id });
		requesters.push(row!.id);
		return row!.id;
	};
	const p = await person(DOMAIN);
	const sub = await person(`sub.${WILD}`);
	const bare = await person(WILD);

	const [category] = await db
		.insert(schema.documentCategory)
		.values({ slug: `ins-${tag}`, position: 0 })
		.returning({ id: schema.documentCategory.id });
	categories.push(category!.id);
	const document = async (slug: string, tier: string) => {
		const [row] = await db
			.insert(schema.document)
			.values({ slug, categoryId: category!.id, tier, position: 0 })
			.returning({ id: schema.document.id });
		documents.push(row!.id);
		return row!.id;
	};
	doc = await document(`ins-nda-${tag}`, 'nda');
	other = await document(`ins-public-${tag}`, 'public');
	await db
		.insert(schema.documentTranslation)
		.values({ documentId: doc, locale: 'en', title: 'The audit report' });

	const request = async (
		name: string,
		values: Partial<typeof schema.accessRequest.$inferInsert> & { createdAt: Date }
	) => {
		const [row] = await db
			.insert(schema.accessRequest)
			.values(values)
			.returning({ id: schema.accessRequest.id });
		requests[name] = row!.id;
	};
	await request('approved', {
		requesterId: p,
		status: 'approved',
		createdAt: at('2021-03-02T23:30:00Z'),
		decidedAt: at('2021-03-03T00:00:00Z')
	});
	await request('denied', {
		requesterId: p,
		status: 'denied',
		createdAt: at('2021-03-03T10:00:00Z'),
		decidedAt: at('2021-03-05T10:00:00Z'),
		decidedByStaffId: approver
	});
	await request('pending', {
		requesterId: p,
		status: 'pending',
		createdAt: at('2021-03-03T12:00:00Z')
	});
	await request('unverified', {
		status: 'unverified',
		submittedEmail: `u-${tag}@${DOMAIN}`,
		createdAt: at('2021-03-03T12:00:00Z')
	});
	await request('before', {
		requesterId: p,
		status: 'pending',
		createdAt: at('2021-02-25T12:00:00Z')
	});
	// The first half hour of 1 March in Berlin, the last of February in UTC.
	await request('edge', {
		requesterId: p,
		status: 'pending',
		createdAt: at('2021-02-28T23:30:00Z')
	});
	await request('after', {
		requesterId: p,
		status: 'pending',
		createdAt: at('2021-03-08T00:00:00Z')
	});
	await request('sub', {
		requesterId: sub,
		status: 'pending',
		createdAt: at('2021-03-04T12:00:00Z')
	});
	await request('bare', {
		requesterId: bare,
		status: 'pending',
		createdAt: at('2021-03-04T12:00:00Z')
	});
	await db.insert(schema.accessRequestDocument).values([
		{ requestId: requests.approved!, documentId: doc },
		{ requestId: requests.unverified!, documentId: doc }
	]);
	await db
		.insert(schema.accessRequestTier)
		.values({ requestId: requests.pending!, tier: 'request' });

	const download = (documentId: string, tier: string, actorId: string | null) =>
		db.insert(schema.auditEvent).values({
			at: at('2021-03-03T09:00:00Z'),
			actorType: 'requester',
			actorId,
			action: 'document.downloaded',
			subjectType: 'document_file',
			subjectId: randomUUID(),
			meta: { documentId, tier, watermarked: tier !== 'public' }
		});
	await download(doc, 'nda', p);
	await download(other, 'public', p);
	await download(doc, 'public', null);

	const grant = async (values: Partial<typeof schema.accessGrant.$inferInsert>) => {
		const [row] = await db
			.insert(schema.accessGrant)
			.values({
				requesterId: p,
				termDays: 3650,
				grantedAt: at('2021-03-02T08:00:00Z'),
				expiresAt: at('2031-03-01T08:00:00Z'),
				...values
			})
			.returning({ id: schema.accessGrant.id });
		return row!.id;
	};
	const tiered = await grant({ revokedAt: at('2021-03-04T08:00:00Z') });
	const named = await grant({});
	// Its agreement was never accepted: it neither began nor ended.
	await grant({
		expiresAt: null,
		acceptanceDueAt: at('2021-03-10T08:00:00Z'),
		revokedAt: at('2021-03-04T09:00:00Z')
	});
	await db.insert(schema.accessGrantTier).values({ grantId: tiered, tier: 'nda' });
	await db.insert(schema.accessGrantDocument).values({ grantId: named, documentId: other });

	const client = await createApiClient(db, { staffId: approver, scopes: ['facts:write'] });
	clients.push(client.principalId);
	for (const [key, pattern] of [
		[LABEL, DOMAIN],
		[LABEL_WILD, `*.${WILD}`]
	] as const) {
		const [row] = await db
			.insert(schema.label)
			.values({ key, name: key })
			.returning({ id: schema.label.id });
		labels.push(row!.id);
		await db
			.insert(schema.domainLabel)
			.values({ pattern, labelId: row!.id, assertedBy: client.principalId });
	}
});

afterAll(async () => {
	const { db, schema } = await dbModules();
	// The download events stay: `audit_event` refuses DELETE. Facts go before the client they name.
	await db.delete(schema.domainLabel).where(inArray(schema.domainLabel.labelId, labels));
	await db.delete(schema.label).where(inArray(schema.label.id, labels));
	await db
		.delete(schema.accessRequest)
		.where(inArray(schema.accessRequest.id, Object.values(requests)));
	await db.delete(schema.requester).where(inArray(schema.requester.id, requesters));
	await db.delete(schema.document).where(inArray(schema.document.id, documents));
	await db.delete(schema.documentCategory).where(inArray(schema.documentCategory.id, categories));
	await deleteApiClients(db, clients);
	await people.release();
});

async function read<T = Record<string, never>>(
	name: string,
	input: Partial<InsightQuery> & Record<string, unknown>,
	actor: unknown = inConsole(approver)
): Promise<T> {
	const { getOperation, runOperation } = await opsModules();
	return (await runOperation(getOperation(`insights.${name}`)!, actor as never, input, {
		locale: 'en'
	})) as T;
}

const mine = { ...WEEK, company: DOMAIN };
type Series = { start: string } & Record<string, number>;
const days = (rows: Series[]) =>
	Object.fromEntries(rows.map(({ start, ...rest }) => [start, rest]));

describe('a week of one company, in UTC', () => {
	it('counts the headline, and the week before it when asked', async () => {
		const result = await read<Record<string, unknown>>('headline', { ...mine, compare: true });
		expect(result).toMatchObject({
			period: {
				from: '2021-03-01T00:00:00.000Z',
				to: '2021-03-08T00:00:00.000Z',
				timezone: 'UTC',
				days: 7
			},
			requests: 3,
			decided: 2,
			approved: 1,
			medianDecisionSeconds: (1800 + 2 * 86_400) / 2,
			downloads: 2,
			previous: {
				period: { from: '2021-02-22T00:00:00.000Z', to: '2021-03-01T00:00:00.000Z' },
				requests: 2,
				decided: 0,
				medianDecisionSeconds: null,
				downloads: 0
			}
		});
		expect((await read<{ previous: unknown }>('headline', mine)).previous).toBeNull();
	});

	it('places requests and downloads on their days, with a bucket for each day asked for', async () => {
		const result = await read<{ unit: string; requests: Series[]; downloads: Series[] }>(
			'activity',
			mine
		);
		expect(result.unit).toBe('day');
		expect(result.requests.map((row) => row.start)).toEqual([
			'2021-03-01',
			'2021-03-02',
			'2021-03-03',
			'2021-03-04',
			'2021-03-05',
			'2021-03-06',
			'2021-03-07'
		]);
		expect(days(result.requests)).toMatchObject({
			'2021-03-01': { approved: 0, denied: 0, open: 0 },
			'2021-03-02': { approved: 1, denied: 0, open: 0 },
			'2021-03-03': { approved: 0, denied: 1, open: 1 }
		});
		expect(days(result.downloads)['2021-03-03']).toEqual({ gated: 1, public: 1 });
	});

	it('counts the funnel, the waits and who decided', async () => {
		expect(await read('funnel', mine)).toMatchObject({
			submitted: 3,
			verified: null,
			approved: 1,
			downloaded: 1,
			previous: null
		});
		expect(await read('decisions', mine)).toMatchObject({
			bins: [
				{ upToSeconds: 3600, count: 1 },
				{ upToSeconds: 14_400, count: 0 },
				{ upToSeconds: 86_400, count: 0 },
				{ upToSeconds: 259_200, count: 1 },
				{ upToSeconds: 604_800, count: 0 },
				{ upToSeconds: null, count: 0 }
			],
			byRule: 1,
			byStaff: 1
		});
	});

	it('counts grants where their access began and where they were revoked, and none that never began', async () => {
		const { buckets } = await read<{ buckets: Series[] }>('grants', mine);
		expect(days(buckets)).toMatchObject({
			'2021-03-02': { started: 0, ended: 0 },
			'2021-03-03': { started: 2, ended: 0 },
			'2021-03-04': { started: 0, ended: 1 }
		});
	});

	it('ranks documents by downloads and by requests, titled in the caller’s locale', async () => {
		const top = await read<{ documents: unknown[] }>('downloads', mine);
		expect(top.documents).toHaveLength(2);
		expect(top.documents).toContainEqual({
			documentId: doc,
			slug: `ins-nda-${tag}`,
			title: 'The audit report',
			count: 1
		});
		expect(top.documents).toContainEqual({
			documentId: other,
			slug: `ins-public-${tag}`,
			title: null,
			count: 1
		});
		expect(
			(await read<{ documents: unknown[] }>('downloads', { ...mine, limit: 1 })).documents
		).toHaveLength(1);
		expect((await read<{ documents: unknown[] }>('demand', mine)).documents).toEqual([
			{ documentId: doc, slug: `ins-nda-${tag}`, title: 'The audit report', count: 1 }
		]);
	});

	it('names the company with its requests and downloads', async () => {
		expect((await read<{ companies: unknown[] }>('companies', mine)).companies).toEqual([
			{ domain: DOMAIN, requests: 3, downloads: 2 }
		]);
	});
});

describe('the timezone', () => {
	const berlin = { ...mine, timezone: 'Europe/Berlin' };

	it('moves the edges of the range and the day a request falls on', async () => {
		const result = await read<{ period: unknown; requests: Series[] }>('activity', berlin);
		expect(result.period).toMatchObject({
			from: '2021-02-28T23:00:00.000Z',
			to: '2021-03-07T23:00:00.000Z',
			timezone: 'Europe/Berlin'
		});
		expect(days(result.requests)).toMatchObject({
			'2021-03-01': { open: 1 },
			'2021-03-02': { approved: 0, open: 0 },
			'2021-03-03': { approved: 1, denied: 1, open: 1 }
		});
		expect((await read<{ requests: number }>('headline', berlin)).requests).toBe(4);
	});

	it('moves the weekday and hour of an arrival', async () => {
		const utc = (await read<{ grid: number[][] }>('arrivals', mine)).grid;
		expect(utc[1]![23]).toBe(1);
		expect(utc[2]![10]).toBe(1);
		expect(utc.flat().reduce((sum, value) => sum + value, 0)).toBe(3);

		const local = (await read<{ grid: number[][] }>('arrivals', berlin)).grid;
		expect(local[2]![0]).toBe(1);
		expect(local[2]![11]).toBe(1);
		expect(local[0]![0]).toBe(1);
		expect(local[1]![23]).toBe(0);
	});

	it('cuts weeks from Monday and months from the first, in a longer range', async () => {
		const weeks = await read<{ unit: string; requests: Series[] }>('activity', {
			from: '2021-01-01',
			to: '2021-03-07',
			company: DOMAIN
		});
		expect(weeks.unit).toBe('week');
		expect(weeks.requests[0]!.start).toBe('2020-12-28');
		expect(days(weeks.requests)['2021-03-01']).toEqual({ approved: 1, denied: 1, open: 1 });

		const months = await read<{ unit: string; requests: Series[] }>('activity', {
			from: '2020-04-01',
			to: '2021-03-07',
			company: DOMAIN
		});
		expect(months.unit).toBe('month');
		expect(months.requests).toHaveLength(12);
		expect(days(months.requests)['2021-02-01']).toEqual({ approved: 0, denied: 0, open: 2 });
	});
});

describe('the filters', () => {
	it('by document: the requests that name it, its downloads, the grants that cover it', async () => {
		const only = { ...WEEK, documentId: doc };
		// The unverified request has no requester, so only this filter reaches it.
		expect(await read('funnel', only)).toMatchObject({ submitted: 2, verified: null, approved: 1 });
		expect((await read<{ downloads: number }>('headline', only)).downloads).toBe(2);
		const { buckets } = await read<{ buckets: Series[] }>('grants', only);
		expect(days(buckets)['2021-03-03']).toEqual({ started: 1, ended: 0 });
	});

	it('by tier: a request for the tier or for a document at it, a download at it, a grant of it', async () => {
		const nda = { ...mine, tier: 'nda' as const };
		expect(await read('headline', nda)).toMatchObject({ requests: 1, approved: 1, downloads: 1 });
		const { buckets } = await read<{ buckets: Series[] }>('grants', nda);
		expect(days(buckets)['2021-03-03']).toEqual({ started: 1, ended: 0 });

		expect(await read('headline', { ...mine, tier: 'request' })).toMatchObject({
			requests: 1,
			approved: 0,
			downloads: 0
		});
		expect(await read('headline', { ...mine, tier: 'public' })).toMatchObject({
			requests: 0,
			downloads: 1
		});
	});

	it('by label: an exact pattern, and a wildcard that leaves the bare domain out', async () => {
		expect(await read('headline', { ...WEEK, label: LABEL })).toMatchObject({
			requests: 3,
			downloads: 2
		});
		expect(await read('headline', { ...WEEK, label: LABEL_WILD })).toMatchObject({
			requests: 1,
			downloads: 0
		});
		expect(
			(await read<{ companies: unknown[] }>('companies', { ...WEEK, label: LABEL_WILD })).companies
		).toEqual([{ domain: `sub.${WILD}`, requests: 1, downloads: 0 }]);
	});
});

describe('a document filter', () => {
	const asked = (search: Record<string, string>) =>
		read<{ documents: { documentId: string; count: number }[] }>('demand', { ...WEEK, ...search });

	it('ranks only that document, though a request it keeps names another', async () => {
		const { db, schema } = await dbModules();
		await db
			.insert(schema.accessRequestDocument)
			.values({ requestId: requests.approved!, documentId: other });
		try {
			expect((await asked({ company: DOMAIN })).documents).toHaveLength(2);
			expect((await asked({ documentId: doc })).documents).toMatchObject([
				{ documentId: doc, count: 2 }
			]);
		} finally {
			await db
				.delete(schema.accessRequestDocument)
				.where(eq(schema.accessRequestDocument.documentId, other));
		}
	});

	it('takes an id in capitals', async () => {
		expect(await read('headline', { ...WEEK, documentId: doc.toUpperCase() })).toMatchObject({
			requests: 2,
			downloads: 2
		});
	});
});

describe('a timezone Postgres does not know', () => {
	it('counts as UTC, and one it knows is kept', async () => {
		const { db } = await dbModules();
		const { knownTimeZone } = await import('../../src/lib/server/analytics');
		expect(await knownTimeZone(db, 'Mars/Olympus')).toBe('UTC');
		expect(await knownTimeZone(db, 'Europe/Berlin')).toBe('Europe/Berlin');
	});
});

describe('who may read', () => {
	it('refuses a contributor, and lets an approver’s agent read what the approver reads', async () => {
		const contributor = await people.person('contributor');
		expect(await caught(read('headline', mine, inConsole(contributor)))).toMatchObject({
			code: 'forbidden'
		});

		const agent = await people.agentOf(approver);
		expect((await read<{ companies: unknown[] }>('companies', mine, agent)).companies).toEqual([
			{ domain: DOMAIN, requests: 3, downloads: 2 }
		]);
	});

	it('lets an API client read with insights:read, and names the scope to one without', async () => {
		const { db } = await dbModules();
		const service = async (scopes: ('insights:read' | 'content:read')[]) => {
			const client = await createApiClient(db, { staffId: approver, scopes });
			clients.push(client.principalId);
			return {
				kind: 'service',
				principalId: client.principalId,
				credentialId: client.credentialId,
				tokenScopes: scopes
			};
		};

		expect(await read('headline', mine, await service(['insights:read']))).toMatchObject({
			requests: 3
		});
		expect(await caught(read('headline', mine, await service(['content:read'])))).toMatchObject({
			code: 'forbidden',
			scope: 'insights:read'
		});
	});

	it('refuses a range or a timezone it cannot count, naming the field', async () => {
		for (const [input, field] of [
			[{ timezone: '+02:00' }, 'timezone'],
			[{ from: '2021-03-01' }, 'to'],
			[{ to: '2021-03-01' }, 'from'],
			[{ ...WEEK, window: 7 }, 'window'],
			[{ from: '2021-03-07', to: '2021-03-01' }, 'to'],
			[{ from: '2021-02-01', to: '2021-02-31' }, 'to'],
			[{ window: 5000 }, 'window'],
			[{ company: 'acme' }, 'company'],
			[{ label: 'Not A Key' }, 'label']
		] as const) {
			expect(await caught(read('headline', input)), field).toMatchObject({
				code: 'invalid',
				field
			});
		}
	});
});

describe('a mark on a chart, as a list of requests', () => {
	async function listed(search: string) {
		const { db } = await dbModules();
		const { requestDrill } = await import('../../src/lib/server/analytics/drill');
		const { listRequestsForAdmin, unverifiedCount } =
			await import('../../src/lib/server/access/queue');
		const drill = await requestDrill(db, new URLSearchParams(search));
		const rows = await listRequestsForAdmin(db, { where: drill.where });
		return {
			active: drill.active,
			ids: rows.map((row) => row.id).sort(),
			unverified: drill.unlisted ? await unverifiedCount(db, drill.where) : 0
		};
	}
	const ids = (...names: string[]) => names.map((name) => requests[name]!).sort();
	const week = `from=${WEEK.from}&to=${WEEK.to}&company=${DOMAIN}`;

	it('lists what the column, the cell, the step and the bin counted', async () => {
		expect((await listed(week)).ids).toEqual(ids('approved', 'denied', 'pending'));
		expect((await listed(`${week}&bucket=2021-03-03`)).ids).toEqual(ids('denied', 'pending'));
		expect((await listed(`${week}&weekday=2&hour=23`)).ids).toEqual(ids('approved'));
		expect((await listed(`${week}&stage=approved`)).ids).toEqual(ids('approved'));
		expect((await listed(`${week}&stage=downloaded`)).ids).toEqual(ids('approved'));
		expect((await listed(`${week}&wait=3`)).ids).toEqual(ids('denied'));
		expect((await listed(`${week}&wait=1`)).ids).toEqual([]);
	});

	it('cuts the bucket in the timezone of the chart', async () => {
		expect((await listed(`${week}&tz=Europe/Berlin&bucket=2021-03-03`)).ids).toEqual(
			ids('approved', 'denied', 'pending')
		);
		expect((await listed(`${week}&tz=Europe/Berlin&weekday=3&hour=0`)).ids).toEqual(
			ids('approved')
		);
	});

	it('says how many requests of the selection were never verified, as they are not listed', async () => {
		const result = await listed(`from=${WEEK.from}&to=${WEEK.to}&document=${doc}`);
		expect(result).toEqual({ active: true, ids: ids('approved'), unverified: 1 });
		expect(
			(await listed(`from=${WEEK.from}&to=${WEEK.to}&document=${doc}&stage=approved`)).unverified
		).toBe(0);
	});

	it('narrows nothing for an address that names nothing', async () => {
		const result = await listed('segment=all');
		expect(result.active).toBe(false);
		expect(result.ids).toEqual(expect.arrayContaining(ids('before', 'after', 'approved')));
	});
});
