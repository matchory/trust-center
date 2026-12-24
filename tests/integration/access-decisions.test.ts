import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decideRequest, DecisionRejected } from '../../src/lib/server/access/decide';
import { submitRequest } from '../../src/lib/server/access/submit';
import { requestTimeline } from '../../src/lib/server/access/timeline';
import { createGroup } from '../../src/lib/server/access/groups';
import { grantGroups, grantTiers } from '../../src/lib/server/access/scope';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { grantRequirements } from '../../src/lib/server/nda/requirements';
import { defaultTemplateSetting } from '../../src/lib/server/nda/settings';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantDocument,
	accessGroup,
	accessRequest,
	auditEvent,
	documentCategory,
	document as documentTable,
	ndaTemplate,
	ndaTemplateVersion,
	requester,
	staffUser
} from '../../src/lib/server/db/schema';
import { BY, seedAgreement } from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;
let docA: string;
let docB: string;
let ndaDoc: string;
let staffId: string;
let categoryId: string;
const requestIds: string[] = [];
const templateIds: string[] = [];
const groupIds: string[] = [];

const DEFAULT_TTL_DAYS = 30;
const LOCALES = ['de', 'en'];

beforeAll(async () => {
	useTestConfig();
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	cleanUpMail = await queuedMailCleanup(db);

	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `dec-${randomUUID()}` })
		.returning();

	categoryId = category!.id;

	const insert = async (tier: 'request' | 'nda') => {
		const [row] = await db
			.insert(documentTable)
			.values({
				slug: `dec-${randomUUID()}`,
				categoryId: category!.id,
				tier,
				status: 'published'
			})
			.returning({ id: documentTable.id });
		return row!.id;
	};

	docA = await insert('request');
	docB = await insert('request');
	ndaDoc = await insert('nda');

	const [staff] = await db
		.insert(staffUser)
		.values({
			oidcSub: `sub-${randomUUID()}`,
			email: `approver-${randomUUID()}@matchory.example`,
			name: 'An Approver',
			role: 'approver'
		})
		.returning({ id: staffUser.id });
	staffId = staff!.id;
});

afterAll(async () => {
	await cleanUpMail();
	// Grants first: `access_grant_nda` is RESTRICT, so one left fails a later file's cleanup.
	const people = await db
		.select({ id: accessRequest.requesterId })
		.from(accessRequest)
		.where(inArray(accessRequest.id, requestIds));
	const requesterIds = people.flatMap((row) => (row.id ? [row.id] : []));
	await db.delete(accessGrant).where(inArray(accessGrant.requesterId, requesterIds));
	await db.delete(accessRequest).where(inArray(accessRequest.id, requestIds));
	await db.delete(requester).where(inArray(requester.id, requesterIds));
	await db.delete(documentTable).where(eq(documentTable.categoryId, categoryId));
	await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
	await db.delete(accessGroup).where(inArray(accessGroup.id, groupIds));
	await db.delete(ndaTemplateVersion).where(inArray(ndaTemplateVersion.templateId, templateIds));
	await db.delete(ndaTemplate).where(inArray(ndaTemplate.id, templateIds));
	await db.delete(staffUser).where(eq(staffUser.id, staffId));
	await close();
});

async function pendingRequest(): Promise<string> {
	const { requestId, magicLinkToken } = await submitRequest(db, {
		email: `person-${randomUUID()}@nomatch-${Date.now()}.example`,
		name: 'A Person',
		company: 'Acme',
		justification: null,
		documentIds: [docA, docB],
		tiers: [],
		locale: 'de',
		origin: {}
	});

	requestIds.push(requestId);

	const outcome = await verifyRequest(db, {
		token: magicLinkToken,
		ip: null,
		ua: null,
		locale: 'de'
	});

	if (!outcome.ok || outcome.status !== 'pending') {
		throw new Error(`fixture request is not pending — got ${JSON.stringify(outcome)}`);
	}

	return requestId;
}

function grantsFor(requestId: string) {
	return db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId));
}

describe('decideRequest', () => {
	it('approves with the staff-chosen scope, not the requested one', async () => {
		const requestId = await pendingRequest();

		const { status, grantId } = (await decideRequest(db, {
			requestId,
			staff: { id: staffId },
			origin: {},
			decision: 'approve',
			documentIds: [docA],
			tiers: [],
			groupIds: [],
			termDays: DEFAULT_TTL_DAYS,
			reason: null,
			requirements: []
		}))!;

		expect(status).toBe('approved');

		const [row] = await db.select().from(accessRequest).where(eq(accessRequest.id, requestId));
		expect(row?.status).toBe('approved');
		expect(row?.decidedByStaffId).toBe(staffId);
		expect(row?.decidedAt).not.toBeNull();

		const grants = await grantsFor(requestId);
		expect(grants).toHaveLength(1);

		const scope = await db
			.select({ documentId: accessGrantDocument.documentId })
			.from(accessGrantDocument)
			.where(eq(accessGrantDocument.grantId, grantId!));

		expect(scope.map((entry) => entry.documentId)).toEqual([docA]);
	});

	it('falls back to the default term when no expiry is named', async () => {
		const requestId = await pendingRequest();

		await decideRequest(db, {
			requestId,
			staff: { id: staffId },
			origin: {},
			decision: 'approve',
			documentIds: [docA],
			tiers: [],
			groupIds: [],
			termDays: DEFAULT_TTL_DAYS,
			reason: null,
			requirements: []
		});

		const [grant] = await grantsFor(requestId);
		const days = (grant!.expiresAt!.getTime() - Date.now()) / (24 * 60 * 60 * 1000);

		expect(days).toBeGreaterThan(DEFAULT_TTL_DAYS - 1);
		expect(days).toBeLessThanOrEqual(DEFAULT_TTL_DAYS);
	});

	it('honours a term shorter than the default', async () => {
		const requestId = await pendingRequest();

		await decideRequest(db, {
			requestId,
			staff: { id: staffId },
			origin: {},
			decision: 'approve',
			documentIds: [],
			tiers: ['request'],
			groupIds: [],
			termDays: 7,
			reason: null,
			requirements: []
		});

		const [grant] = await grantsFor(requestId);
		const days = (grant!.expiresAt!.getTime() - Date.now()) / (24 * 60 * 60 * 1000);

		expect(days).toBeGreaterThan(6);
		expect(days).toBeLessThanOrEqual(7);
		expect(grant?.termDays).toBe(7);
		expect(await grantTiers(db, grant!.id)).toEqual(['request']);
	});

	it('denies with a reason and creates no grant', async () => {
		const requestId = await pendingRequest();

		const { status } = (await decideRequest(db, {
			requestId,
			staff: { id: staffId },
			origin: {},
			decision: 'deny',
			documentIds: [],
			tiers: [],
			groupIds: [],
			termDays: DEFAULT_TTL_DAYS,
			reason: 'Not a customer',
			requirements: []
		}))!;

		expect(status).toBe('denied');

		const [row] = await db.select().from(accessRequest).where(eq(accessRequest.id, requestId));
		expect(row?.status).toBe('denied');
		expect(row?.reason).toBe('Not a customer');
		expect(await grantsFor(requestId)).toHaveLength(0);
	});

	it('keeps a question’s text beside the request, and the timeline shows it on its step', async () => {
		const requestId = await pendingRequest();
		const ask = (question: string, questionAskedAt: Date | null) =>
			decideRequest(db, {
				requestId,
				staff: { id: staffId },
				origin: {},
				decision: 'request_info',
				documentIds: [],
				tiers: [],
				groupIds: [],
				termDays: null,
				reason: null,
				question,
				questionAskedAt,
				requirements: []
			});

		await ask('Which entity signs?', null);
		const [first] = await db.select().from(accessRequest).where(eq(accessRequest.id, requestId));
		await ask('And for which product?', first!.questionAskedAt);

		const asked = (await requestTimeline(db, requestId)).filter((entry) => entry.step === 'asked');
		expect(asked.map((entry) => entry.question)).toEqual([
			'Which entity signs?',
			'And for which product?'
		]);

		const events = await db
			.select({ meta: auditEvent.meta })
			.from(auditEvent)
			.where(eq(auditEvent.subjectId, requestId));
		expect(JSON.stringify(events)).not.toContain('Which entity');
	});

	it('leaves an info request undecided and creates no grant', async () => {
		const requestId = await pendingRequest();

		const { status } = (await decideRequest(db, {
			requestId,
			staff: { id: staffId },
			origin: {},
			decision: 'request_info',
			documentIds: [],
			tiers: [],
			groupIds: [],
			termDays: DEFAULT_TTL_DAYS,
			reason: 'Which entity are you contracting through?',
			requirements: []
		}))!;

		expect(status).toBe('info_requested');

		const [row] = await db.select().from(accessRequest).where(eq(accessRequest.id, requestId));
		expect(row?.status).toBe('info_requested');
		expect(row?.decidedAt).toBeNull();
		expect(await grantsFor(requestId)).toHaveLength(0);
	});

	it('refuses to decide an already-decided request', async () => {
		const requestId = await pendingRequest();
		const approve = () =>
			decideRequest(db, {
				requestId,
				staff: { id: staffId },
				origin: {},
				decision: 'approve',
				documentIds: [docA],
				tiers: [],
				groupIds: [],
				termDays: DEFAULT_TTL_DAYS,
				reason: null,
				requirements: []
			});

		await approve();
		await expect(approve()).rejects.toBeInstanceOf(DecisionRejected);

		expect(await grantsFor(requestId)).toHaveLength(1);
	});

	it('approves a decision naming an NDA-tier document, waiting on the default agreement', async () => {
		const previous = await defaultTemplateSetting.get(db);
		const { templateId } = await seedAgreement(db, {
			slug: `dec-nda-${randomUUID().slice(0, 8)}`,
			locales: LOCALES
		});
		templateIds.push(templateId);
		await defaultTemplateSetting.set(db, templateId);

		try {
			const requestId = await pendingRequest();

			const { grantId } = (await decideRequest(db, {
				requestId,
				staff: { id: staffId },
				origin: {},
				decision: 'approve',
				documentIds: [docA, ndaDoc],
				tiers: [],
				groupIds: [],
				termDays: DEFAULT_TTL_DAYS,
				reason: null,
				requirements: []
			}))!;

			const [grant] = await grantsFor(requestId);
			expect(grant?.expiresAt).toBeNull();
			expect(grant?.acceptanceDueAt).not.toBeNull();
			expect(await grantRequirements(db, grantId!)).toMatchObject([
				{ templateId, disposition: 'required' }
			]);
		} finally {
			await defaultTemplateSetting.set(db, previous);
		}
	});

	it('grants the staff-chosen scope, not the requested one', async () => {
		const requestId = await pendingRequest();
		const groupId = await createGroup(db, { slug: `customer-${randomUUID()}`, position: 0 }, BY);
		groupIds.push(groupId);

		const { grantId } = (await decideRequest(db, {
			requestId,
			staff: { id: staffId },
			origin: {},
			decision: 'approve',
			documentIds: [],
			tiers: [],
			groupIds: [groupId],
			termDays: 30,
			reason: null,
			requirements: []
		}))!;

		expect(await grantTiers(db, grantId!)).toEqual([]);
		expect(await grantGroups(db, grantId!)).toEqual([groupId]);
	});

	it('refuses an approval that grants nothing', async () => {
		const requestId = await pendingRequest();

		await expect(
			decideRequest(db, {
				requestId,
				staff: { id: staffId },
				origin: {},
				decision: 'approve',
				documentIds: [],
				tiers: [],
				groupIds: [],
				termDays: DEFAULT_TTL_DAYS,
				reason: null,
				requirements: []
			})
		).rejects.toBeInstanceOf(DecisionRejected);
	});
});
