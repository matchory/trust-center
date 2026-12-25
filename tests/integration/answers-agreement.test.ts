import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { normalizeQuestion } from '../../src/lib/answers/normalize';
import { GATED_TIERS } from '../../src/lib/content-types';
import { blockedGrants } from '../../src/lib/server/access/blocked';
import { decideRequest } from '../../src/lib/server/access/decide';
import { grantDisplayStates } from '../../src/lib/server/access/display-state';
import {
	closeUnacceptedGrants,
	postponeUnaskedDeadlines,
	sendAcceptanceReminders
} from '../../src/lib/server/access/expiry';
import { heldBackDocuments } from '../../src/lib/server/access/grants';
import { inviteRequester } from '../../src/lib/server/access/invite';
import { showsRestrictedAnswersSetting } from '../../src/lib/server/access/portal-settings';
import { setGrantTiers } from '../../src/lib/server/access/scope';
import { submitRequest } from '../../src/lib/server/access/submit';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { answerAccess } from '../../src/lib/server/access/your-answers';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantDocument,
	accessRequest,
	accessRule,
	answer,
	answerTranslation,
	document,
	documentCategory,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	outboundEmail,
	requester,
	setting,
	staffUser
} from '../../src/lib/server/db/schema';
import { outstandingAgreements } from '../../src/lib/server/access/agreements';
import { recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { activateGrants } from '../../src/lib/server/nda/activation';
import { grantRequirements, proposeRequirements } from '../../src/lib/server/nda/requirements';
import { defaultTemplateSetting } from '../../src/lib/server/nda/settings';
import { waiveGrantAgreement } from '../../src/lib/server/nda/waive';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';
import { useTestConfig } from '../helpers/config';
import {
	inDays,
	seedAgreement,
	seedDocument,
	seedGrant,
	seedInertGrant,
	seedRequest,
	seedRequester,
	seedRule,
	seedStaff
} from '../setup/fixtures';

const LOCALES = ['de', 'en'];
const OPTIONS = { locales: LOCALES, baseUrl: 'https://trust.example.com', linkTtlMinutes: 15 };
const SETTINGS = [showsRestrictedAnswersSetting.key, defaultTemplateSetting.key];

let db: Db;
let close: () => Promise<void>;
let categoryId: string;
let staffId: string;
let agreement: Awaited<ReturnType<typeof seedAgreement>>;
let requesterId: string;
let requesters: string[];
let documents: string[];
let rules: string[];
let foreignDocuments: { id: string; tier: string }[];
let foreignAnswers: string[];

const setTier = (rows: readonly { id: string }[], tier: string) =>
	db
		.update(document)
		.set({ tier })
		.where(
			inArray(
				document.id,
				rows.map((row) => row.id)
			)
		);

beforeAll(async () => {
	useTestConfig();
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	// A grant for a whole tier also covers what earlier files on this worker left behind.
	foreignDocuments = await db
		.select({ id: document.id, tier: document.tier })
		.from(document)
		.where(inArray(document.tier, [...GATED_TIERS]));
	await setTier(foreignDocuments, 'public');
	foreignAnswers = (
		await db
			.update(answer)
			.set({ published: false })
			.where(eq(answer.published, true))
			.returning({ id: answer.id })
	).map((row) => row.id);
	staffId = await seedStaff(db);
	agreement = await seedAgreement(db, { slug: `answers-${randomUUID()}`, locales: LOCALES });
	categoryId = await insertAnswerCategory(db, 'answers-agreement');
	for (const tier of ['request', 'nda'] as const) {
		const slug = `aa-${tier}-${randomUUID().slice(0, 8)}`;
		const [row] = await db
			.insert(answer)
			.values({ slug, tier, published: true, categoryId })
			.returning({ id: answer.id });
		await db.insert(answerTranslation).values({
			answerId: row!.id,
			locale: 'de',
			question: slug,
			normalized: normalizeQuestion(slug),
			answer: slug
		});
	}
});

beforeEach(async () => {
	documents = [];
	rules = [];
	requesterId = await seedRequester(db);
	requesters = [requesterId];
	await showsRestrictedAnswersSetting.set(db, true);
	await defaultTemplateSetting.set(db, agreement.templateId);
});

afterEach(async () => {
	const people = await db
		.select({ email: requester.email })
		.from(requester)
		.where(inArray(requester.id, requesters));
	await db.delete(outboundEmail).where(
		inArray(
			outboundEmail.to,
			people.map((row) => row.email)
		)
	);
	await db.delete(accessGrant).where(inArray(accessGrant.requesterId, requesters));
	await db.delete(accessRequest).where(inArray(accessRequest.requesterId, requesters));
	await db.delete(ndaAcceptance).where(inArray(ndaAcceptance.requesterId, requesters));
	await db.delete(requester).where(inArray(requester.id, requesters));
	await db.delete(accessRule).where(inArray(accessRule.id, rules));
	const removed = await db
		.delete(document)
		.where(inArray(document.id, documents))
		.returning({ categoryId: document.categoryId });
	await db.delete(documentCategory).where(
		inArray(
			documentCategory.id,
			removed.map((row) => row.categoryId)
		)
	);
	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: null })
		.where(eq(ndaTemplateVersion.id, agreement.versionId));
	await db.delete(setting).where(inArray(setting.key, SETTINGS));
});

afterAll(async () => {
	for (const tier of GATED_TIERS) {
		await setTier(
			foreignDocuments.filter((row) => row.tier === tier),
			tier
		);
	}
	await db.update(answer).set({ published: true }).where(inArray(answer.id, foreignAnswers));
	await deleteAnswerCategories(db, [categoryId]);
	await db
		.delete(ndaTemplateVersion)
		.where(eq(ndaTemplateVersion.templateId, agreement.templateId));
	await db.delete(ndaTemplate).where(eq(ndaTemplate.id, agreement.templateId));
	await db.delete(staffUser).where(eq(staffUser.id, staffId));
	await close();
});

type Tier = 'request' | 'nda';

async function waiting(tiers: Tier[], dueInDays = 14): Promise<string> {
	const grantId = await seedInertGrant(db, { requesterId, requires: [], dueInDays });
	await setGrantTiers(db, grantId, tiers);
	return grantId;
}

async function running(tiers: Tier[]): Promise<string> {
	const grantId = await seedGrant(db, { requesterId });
	await setGrantTiers(db, grantId, tiers);
	return grantId;
}

async function publishDocument(tier: Tier): Promise<string> {
	const documentId = await seedDocument(db, { slug: `aa-doc-${randomUUID()}`, tier });
	documents.push(documentId);
	return documentId;
}

const waive = (grantId: string) =>
	waiveGrantAgreement(
		db,
		grantId,
		{ templateId: agreement.templateId, reason: 'on paper' },
		{ staffId },
		OPTIONS
	);

const accept = () =>
	recordAcceptance(db, {
		requesterId,
		versionId: agreement.versionId,
		typedName: 'A Person',
		sha256: agreement.sha256,
		ip: null,
		ua: null,
		locales: LOCALES
	});

const activate = () => activateGrants(db, requesterId, { scope: 'person', locales: LOCALES });

const retire = () =>
	db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.id, agreement.versionId));

async function mails(id = requesterId) {
	const [person] = await db
		.select({ email: requester.email })
		.from(requester)
		.where(eq(requester.id, id));
	return db
		.select({ template: outboundEmail.template, payload: outboundEmail.payload })
		.from(outboundEmail)
		.where(eq(outboundEmail.to, person!.email));
}

async function grantRow(grantId: string) {
	const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId));
	return row!;
}

const outstanding = async () =>
	(await outstandingAgreements(db, requesterId, { locale: 'de' })).map((row) => row.templateId);

describe('waiving an agreement that nda answers need', () => {
	it.each([
		['answers only', false],
		['answers and documents', true]
	])('opens a running grant that covers %s', async (_, withDocument) => {
		if (withDocument) await publishDocument('nda');
		const grantId = await running(['nda']);
		expect(await answerAccess(db, requesterId)).toEqual([]);

		expect(await waive(grantId)).toBe('waived');

		expect(await answerAccess(db, requesterId)).toEqual(['nda']);
		expect(await outstanding()).toEqual([]);
		expect(await waive(grantId)).toBe('not_owed');
	});

	it.each([
		['answers only', false, { documentCount: 0, answerCount: 1 }],
		['answers and documents', true, { documentCount: 1, answerCount: 1 }]
	])('starts a waiting grant that covers %s, and says so', async (_, withDocument, counts) => {
		if (withDocument) await publishDocument('nda');
		const grantId = await waiting(['nda']);

		expect(await waive(grantId)).toBe('waived');

		expect((await grantRow(grantId)).expiresAt).toBeInstanceOf(Date);
		expect(await mails()).toMatchObject([{ template: 'access_started', payload: counts }]);
	});

	it('is still possible for documents alone, and changes nothing about answers', async () => {
		await showsRestrictedAnswersSetting.set(db, false);
		await publishDocument('nda');
		const grantId = await waiting(['nda']);

		expect(await waive(grantId)).toBe('waived');
		expect(await mails()).toMatchObject([
			{ template: 'access_started', payload: { documentCount: 1, answerCount: 0 } }
		]);
		expect(await answerAccess(db, requesterId)).toEqual([]);
	});

	it.each([
		['the portal shows no restricted answers', showsRestrictedAnswersSetting.key],
		['no default agreement is set', defaultTemplateSetting.key]
	])('is refused while %s', async (_, key) => {
		await db.delete(setting).where(eq(setting.key, key));
		const grantId = await running(['nda']);

		expect(await waive(grantId)).toBe('not_owed');
	});

	it('is refused for a grant that names a document instead of the tier', async () => {
		const documentId = await publishDocument('request');
		const grantId = await seedGrant(db, { requesterId });
		await db.insert(accessGrantDocument).values({ grantId, documentId });

		expect(await waive(grantId)).toBe('not_owed');
	});
});

describe('a waiting grant that covers answers', () => {
	it('starts at once when they need no agreement', async () => {
		const grantId = await waiting(['request']);
		expect((await activate()).activated).toEqual([grantId]);
	});

	it('starts only once the agreement they need is accepted', async () => {
		const grantId = await waiting(['request', 'nda']);
		expect((await activate()).activated).toEqual([]);
		expect(await outstanding()).toEqual([agreement.templateId]);
		expect(await answerAccess(db, requesterId)).toEqual([]);

		await accept();
		expect((await activate()).activated).toEqual([grantId]);
		expect((await answerAccess(db, requesterId)).sort()).toEqual(['nda', 'request']);
	});

	it('is not started, nor closed, by answers the portal does not show', async () => {
		await showsRestrictedAnswersSetting.set(db, false);
		const grantId = await waiting(['request', 'nda'], -1);

		expect((await activate()).activated).toEqual([]);
		await closeUnacceptedGrants(db, OPTIONS);
		expect((await grantRow(grantId)).closedAt).toBeNull();
	});

	it('is reminded before its deadline and closed after it', async () => {
		const reminded = await waiting(['nda'], 1);
		await postponeUnaskedDeadlines(db, { ...OPTIONS, reminderDays: 3, dueDays: 14 });
		await sendAcceptanceReminders(db, { ...OPTIONS, reminderDays: 3 });
		expect(await mails()).toMatchObject([{ template: 'acceptance_expiring' }]);

		await db
			.update(accessGrant)
			.set({ acceptanceDueAt: inDays(-1) })
			.where(eq(accessGrant.id, reminded));
		await closeUnacceptedGrants(db, OPTIONS);
		expect((await grantRow(reminded)).closedAt).toBeInstanceOf(Date);
	});

	it('lists the documents it holds back, though only its answers need the agreement', async () => {
		const documentId = await publishDocument('request');
		await waiting(['request', 'nda']);

		expect((await heldBackDocuments(db, requesterId, OPTIONS)).waiting).toEqual([documentId]);
		await retire();
		expect((await heldBackDocuments(db, requesterId, OPTIONS)).unavailable).toEqual([documentId]);
	});
});

describe('an agreement nobody can accept', () => {
	const shown = async (grantId: string, state: 'active' | 'pending_acceptance') =>
		(await grantDisplayStates(db, [{ id: grantId, state }], LOCALES)).get(grantId);

	it('blocks a running grant only when it opens nothing else', async () => {
		const both = await running(['request', 'nda']);
		const nda = await running(['nda']);
		await retire();

		expect([...(await blockedGrants(db, LOCALES)).keys()]).toEqual(
			expect.arrayContaining([both, nda])
		);
		expect(await shown(both, 'active')).toBe('active');
		expect(await shown(nda, 'active')).toBe('blocked');
	});

	it('can be waived for answers alone', async () => {
		const grantId = await waiting(['nda']);
		await retire();
		expect(await shown(grantId, 'pending_acceptance')).toBe('blocked');

		expect(await waive(grantId)).toBe('waived');
		expect((await grantRow(grantId)).expiresAt).toBeInstanceOf(Date);
	});
});

describe('deciding on access to the nda tier with answers and no documents', () => {
	const scope = { documentIds: [], tiers: ['nda' as const], groupIds: [] };
	const propose = (tiers: Tier[]) =>
		proposeRequirements(
			db,
			{ ...scope, tiers },
			{
				defaultTemplateId: agreement.templateId
			}
		);

	async function approve(disposition: 'required' | 'waived') {
		return decideRequest(db, {
			requestId: await seedRequest(db, { requesterId }),
			staff: { id: staffId, email: null },
			decision: 'approve',
			...scope,
			termDays: 30,
			reason: null,
			requirements: [{ templateId: agreement.templateId, disposition, reason: null }],
			origin: {}
		});
	}

	it('proposes the agreement once, and only for the nda tier', async () => {
		expect(await propose(['nda'])).toEqual([agreement.templateId]);
		expect(await propose(['request'])).toEqual([]);
		await publishDocument('nda');
		expect(await propose(['nda'])).toEqual([agreement.templateId]);
	});

	it('proposes nothing, and refuses nothing, with no default agreement', async () => {
		await db.delete(setting).where(eq(setting.key, defaultTemplateSetting.key));
		expect(await proposeRequirements(db, scope, { defaultTemplateId: null })).toEqual([]);
	});

	it('waits for the agreement when it is required', async () => {
		const outcome = await approve('required');

		expect(outcome?.active).toBe(false);
		expect(await grantRequirements(db, outcome!.grantId!)).toMatchObject([
			{ templateId: agreement.templateId, disposition: 'required' }
		]);
		expect(await mails()).toMatchObject([
			{ template: 'request_acceptance_required', payload: { agreementCount: 1 } }
		]);
	});

	it('starts at once when it is waived, and the mail promises no document', async () => {
		const outcome = await approve('waived');

		expect(outcome?.active).toBe(true);
		expect(await answerAccess(db, requesterId)).toEqual(['nda']);
		expect(await mails()).toMatchObject([
			{ template: 'request_approved', payload: { documentCount: 0, answerCount: 1 } }
		]);
	});

	it('counts the answers in an invitation that still waits', async () => {
		const invited = await inviteRequester(db, {
			...scope,
			email: `invitee-${randomUUID()}@answers.example`,
			name: 'An Invitee',
			company: 'Answers GmbH',
			locale: 'de',
			termDays: 30,
			staffUserId: staffId,
			origin: {}
		});
		requesters.push(invited.requesterId);

		expect(invited).toMatchObject({ inert: true, agreementCount: 1 });
		expect(await mails(invited.requesterId)).toMatchObject([
			{ template: 'invite', payload: { documentCount: 0, answerCount: 1 } }
		]);
	});

	it.each([
		['nda', 'pending'],
		['request', 'approved']
	] as const)('an access rule for the %s tier leaves the request %s', async (tier, status) => {
		const domain = `rule-${randomUUID().slice(0, 8)}.example`;
		rules.push(await seedRule(db, { pattern: domain, priority: 5, tiers: [tier] }));
		const { magicLinkToken } = await submitRequest(db, {
			email: `person@${domain}`,
			name: 'A Person',
			company: 'Acme',
			justification: null,
			documentIds: [],
			tiers: [tier],
			locale: 'en',
			origin: {}
		});

		const outcome = await verifyRequest(db, {
			token: magicLinkToken,
			ip: null,
			ua: null,
			locale: 'en'
		});
		if (!outcome.ok) throw new Error('verification failed');
		requesters.push(outcome.requesterId);
		expect(outcome.status).toBe(status);
	});
});
