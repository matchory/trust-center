import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { countItems, resolveAccess, resolveGrant } from '../../src/lib/server/access/resolve';
import { createGrant } from '../../src/lib/server/access/grants';
import { createGroup, setDocumentGroups } from '../../src/lib/server/access/groups';
import { decideRequest, DecisionRejected } from '../../src/lib/server/access/decide';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantAcceptance,
	accessGrantDocument,
	accessGroup,
	document,
	documentCategory,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	requester,
	staffUser
} from '../../src/lib/server/db/schema';
import {
	DefaultTemplateMissing,
	grantRequirements,
	proposeRequirements,
	recordRequirements,
	RequirementNotRenderable
} from '../../src/lib/server/nda/requirements';
import { recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { activateGrants } from '../../src/lib/server/nda/activation';
import { defaultTemplateSetting } from '../../src/lib/server/nda/settings';
import { createTemplate } from '../../src/lib/server/nda/templates';
import {
	BY,
	seedAgreement,
	seedDocument,
	seedGrant,
	seedInertGrant,
	seedRequest,
	seedRequester
} from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';

const LOCALES = ['de', 'en'];

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;
let staffId: string;

beforeAll(async () => {
	useTestConfig();
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	cleanUpMail = await queuedMailCleanup(db);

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

// Children first: a leftover group or version (RESTRICT) fails later files' cleanup.
afterAll(async () => {
	await cleanUpMail();
	await db.delete(accessGrant);
	await db.delete(ndaAcceptance);
	await db.delete(document);
	await db.delete(documentCategory);
	await db.delete(accessGroup);
	await db.delete(ndaTemplateVersion);
	await db.delete(ndaTemplate);
	await close();
});

beforeEach(async () => {
	await db.delete(accessGrant);
	await db.delete(ndaAcceptance);
	await db.delete(document);
	await db.delete(documentCategory);
	await db.delete(accessGroup);
	await db.delete(ndaTemplateVersion);
	await db.delete(ndaTemplate);
	await db.delete(requester);
});

async function documentCarrying(templateId: string): Promise<string> {
	const documentId = await seedDocument(db, { slug: 'soc2', tier: 'request' });
	const groupId = await createGroup(
		db,
		{
			slug: `carries-${randomUUID().slice(0, 8)}`,
			position: 0,
			ndaTemplateId: templateId
		},
		BY
	);
	await setDocumentGroups(db, documentId, [groupId]);
	return documentId;
}

describe('proposing the agreements a scope requires', () => {
	it('proposes nothing for an empty scope', async () => {
		await seedDocument(db, { slug: 'soc2', tier: 'nda' });
		const { templateId } = await seedAgreement(db, { slug: 'mutual', locales: LOCALES });

		expect(
			await proposeRequirements(
				db,
				{ documentIds: [], tiers: [], groupIds: [] },
				{ defaultTemplateId: templateId }
			)
		).toEqual([]);
	});

	it('takes the agreement of a group a covered document belongs to', async () => {
		const { templateId } = await seedAgreement(db, { slug: 'acme', locales: LOCALES });
		const documentId = await seedDocument(db, { slug: 'pack', tier: 'request' });
		const groupId = await createGroup(
			db,
			{ slug: 'acme', position: 0, ndaTemplateId: templateId },
			BY
		);
		await setDocumentGroups(db, documentId, [groupId]);

		expect(
			await proposeRequirements(
				db,
				{ documentIds: [documentId], tiers: [], groupIds: [] },
				{ defaultTemplateId: null }
			)
		).toEqual([templateId]);
	});

	it('takes every group a document belongs to, not only the one it was reached through', async () => {
		const acme = await seedAgreement(db, { slug: 'acme', locales: LOCALES });
		const bosch = await seedAgreement(db, { slug: 'bosch', locales: LOCALES });
		const documentId = await seedDocument(db, { slug: 'pack', tier: 'request' });
		const acmeGroup = await createGroup(
			db,
			{
				slug: 'acme',
				position: 0,
				ndaTemplateId: acme.templateId
			},
			BY
		);
		const boschGroup = await createGroup(
			db,
			{
				slug: 'bosch',
				position: 1,
				ndaTemplateId: bosch.templateId
			},
			BY
		);
		await setDocumentGroups(db, documentId, [acmeGroup, boschGroup]);

		expect(
			(
				await proposeRequirements(
					db,
					{ documentIds: [], tiers: [], groupIds: [acmeGroup] },
					{ defaultTemplateId: null }
				)
			).sort()
		).toEqual([acme.templateId, bosch.templateId].sort());
	});

	it('adds the default agreement for an nda-tier document reached through a tier blanket', async () => {
		const { templateId } = await seedAgreement(db, { slug: 'mutual', locales: LOCALES });
		await seedDocument(db, { slug: 'pentest', tier: 'nda' });
		await seedDocument(db, { slug: 'soc2', tier: 'request' });

		expect(
			await proposeRequirements(
				db,
				{ documentIds: [], tiers: ['request', 'nda'], groupIds: [] },
				{ defaultTemplateId: templateId }
			)
		).toEqual([templateId]);
	});

	it('ignores a document outside the scope', async () => {
		const { templateId } = await seedAgreement(db, { slug: 'acme', locales: LOCALES });
		const outside = await seedDocument(db, { slug: 'other', tier: 'request' });
		const groupId = await createGroup(
			db,
			{ slug: 'acme', position: 0, ndaTemplateId: templateId },
			BY
		);
		await setDocumentGroups(db, outside, [groupId]);
		const documentId = await seedDocument(db, { slug: 'pack', tier: 'request' });

		expect(
			await proposeRequirements(
				db,
				{ documentIds: [documentId], tiers: [], groupIds: [] },
				{ defaultTemplateId: null }
			)
		).toEqual([]);
	});

	it('fails closed when the scope reaches an nda-tier document and no default is configured', async () => {
		await seedDocument(db, { slug: 'pentest', tier: 'nda' });

		await expect(
			proposeRequirements(
				db,
				{ documentIds: [], tiers: ['nda'], groupIds: [] },
				{ defaultTemplateId: null }
			)
		).rejects.toBeInstanceOf(DefaultTemplateMissing);
	});
});

describe('recording what a grant is waiting on', () => {
	let requesterId: string;
	let acme: string;
	let bosch: string;

	beforeEach(async () => {
		requesterId = await seedRequester(db);
		({ templateId: acme } = await seedAgreement(db, { slug: 'acme', locales: LOCALES }));
		({ templateId: bosch } = await seedAgreement(db, { slug: 'bosch', locales: LOCALES }));
	});

	it('mints an inert grant when a requirement is outstanding', async () => {
		const { grantId } = await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [],
			tiers: ['request'],
			groupIds: [],
			termDays: 30,
			expiresAt: null,
			acceptanceDueAt: new Date(Date.now() + 14 * 86_400_000)
		});

		const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId));
		expect(row?.expiresAt).toBeNull();

		expect((await resolveAccess(db, requesterId, { locales: LOCALES })).documents.open).toEqual([]);
	});

	it('refuses a grant that is neither live nor waiting', async () => {
		await expect(
			db.insert(accessGrant).values({ requesterId, termDays: 30, expiresAt: null })
		).rejects.toMatchObject({
			cause: { message: expect.stringContaining('access_grant_inert_check') }
		});
	});

	it('records a waiver as a row, with the approver and the reason', async () => {
		const grantId = await seedGrant(db, { requesterId });
		await recordRequirements(
			db,
			grantId,
			[
				{ templateId: acme, disposition: 'required', reason: null },
				{ templateId: bosch, disposition: 'waived', reason: 'signed on paper 2026-05-02' }
			],
			staffId,
			{ locales: LOCALES }
		);

		const rows = await grantRequirements(db, grantId);
		expect(rows).toHaveLength(2);
		expect(rows.find((row) => row.ndaTemplateId === bosch)).toMatchObject({
			disposition: 'waived',
			reason: 'signed on paper 2026-05-02',
			decidedByStaffId: staffId
		});
	});

	it('refuses to record a requirement whose template has no renderable version', async () => {
		const draftOnly = await createTemplate(db, { slug: 'unpublished' });
		const grantId = await seedGrant(db, { requesterId });

		await expect(
			recordRequirements(
				db,
				grantId,
				[{ templateId: draftOnly, disposition: 'required', reason: null }],
				staffId,
				{ locales: LOCALES }
			)
		).rejects.toBeInstanceOf(RequirementNotRenderable);
	});

	it('mints a live grant when every requirement is waived', async () => {
		const documentId = await documentCarrying(acme);
		const requestId = await seedRequest(db, { requesterId });

		const { status, grantId } = (await decideRequest(db, {
			requestId,
			staff: { id: staffId },
			origin: {},
			decision: 'approve',
			documentIds: [documentId],
			tiers: [],
			groupIds: [],
			termDays: 30,
			reason: null,
			requirements: [{ templateId: acme, disposition: 'waived', reason: 'on paper' }]
		}))!;

		expect(status).toBe('approved');
		const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId!));
		expect(row?.expiresAt).not.toBeNull();
		expect(row?.acceptanceDueAt).toBeNull();
	});

	it('refuses a waiver of an agreement the decided scope does not carry', async () => {
		const documentId = await documentCarrying(acme);
		const requestId = await seedRequest(db, { requesterId });

		await expect(
			decideRequest(db, {
				requestId,
				staff: { id: staffId },
				origin: {},
				decision: 'approve',
				documentIds: [documentId],
				tiers: [],
				groupIds: [],
				termDays: 30,
				reason: null,
				requirements: [{ templateId: bosch, disposition: 'waived', reason: 'on paper' }]
			})
		).rejects.toBeInstanceOf(DecisionRejected);
		expect(
			await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId))
		).toHaveLength(0);
	});

	it('mints an inert grant with a deadline when a requirement stands', async () => {
		const documentId = await documentCarrying(acme);
		const requestId = await seedRequest(db, { requesterId });

		const { grantId } = (await decideRequest(db, {
			requestId,
			staff: { id: staffId },
			origin: {},
			decision: 'approve',
			documentIds: [documentId],
			tiers: [],
			groupIds: [],
			termDays: 30,
			reason: null,
			requirements: []
		}))!;

		const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId!));
		expect(row?.expiresAt).toBeNull();
		expect(row?.acceptanceDueAt).not.toBeNull();
		expect(await grantRequirements(db, grantId!)).toHaveLength(1);
	});
});

describe('counting what a grant confers', () => {
	it('counts a grant that touches no agreement without narrowing it', async () => {
		// Two groups multiply the joined row, so a plain count(*) would report two documents.
		const documentId = await seedDocument(db, { slug: 'handbook', tier: 'request' });
		const first = await createGroup(db, { slug: 'acme', position: 0, ndaTemplateId: null }, BY);
		const second = await createGroup(db, { slug: 'bosch', position: 1, ndaTemplateId: null }, BY);
		await setDocumentGroups(db, documentId, [first, second]);

		const requesterId = await seedRequester(db);
		const { grantId } = await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [documentId],
			tiers: [],
			groupIds: [],
			expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
			acceptanceDueAt: null,
			termDays: 30
		});

		expect(
			countItems(await resolveGrant(db, grantId, { locales: LOCALES })).open.documentCount
		).toBe(1);
	});

	it('counts a grant behind an unaccepted agreement as delivering nothing', async () => {
		const { templateId } = await seedAgreement(db, { slug: 'mutual', locales: LOCALES });
		await defaultTemplateSetting.set(db, templateId);
		const documentId = await seedDocument(db, { slug: 'soc2', tier: 'nda' });

		const requesterId = await seedRequester(db);
		const { grantId } = await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [documentId],
			tiers: [],
			groupIds: [],
			expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
			acceptanceDueAt: null,
			termDays: 30
		});

		expect(
			countItems(await resolveGrant(db, grantId, { locales: LOCALES })).open.documentCount
		).toBe(0);
	});
});

describe('activating what an acceptance completes', () => {
	let requesterId: string;
	let templateId: string;
	let versionId: string;
	let bodySha: string;

	beforeEach(async () => {
		requesterId = await seedRequester(db);
		({
			templateId,
			versionId,
			sha256: bodySha
		} = await seedAgreement(db, {
			slug: 'acme',
			locales: LOCALES
		}));
	});

	const accept = () =>
		recordAcceptance(db, {
			requesterId,
			versionId,
			typedName: 'A',
			sha256: bodySha,
			ip: null,
			ua: null,
			locales: LOCALES
		});

	it('activates in one step for a requester who already holds a valid acceptance', async () => {
		await accept();

		const documentId = await documentCarrying(templateId);
		const requestId = await seedRequest(db, { requesterId });

		const { grantId } = (await decideRequest(db, {
			requestId,
			staff: { id: staffId },
			origin: {},
			decision: 'approve',
			documentIds: [documentId],
			tiers: [],
			groupIds: [],
			termDays: 30,
			reason: null,
			requirements: [{ templateId, disposition: 'required', reason: null }]
		}))!;

		const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId!));
		expect(row?.expiresAt).not.toBeNull();
		expect(row?.acceptanceDueAt).toBeNull();

		const joins = await db
			.select()
			.from(accessGrantAcceptance)
			.where(eq(accessGrantAcceptance.grantId, grantId!));
		expect(joins).toHaveLength(1);
	});

	it('activates every eligible grant of that requester from one acceptance', async () => {
		const first = await seedInertGrant(db, { requesterId, requires: [templateId] });
		const second = await seedInertGrant(db, { requesterId, requires: [templateId] });
		const documentId = await documentCarrying(templateId);
		await db
			.insert(accessGrantDocument)
			.values([first, second].map((grantId) => ({ grantId, documentId })));
		await accept();

		const { activated } = await activateGrants(db, requesterId, {
			scope: 'person',
			locales: LOCALES,
			now: new Date()
		});

		expect(activated.sort()).toEqual([first, second].sort());
	});

	it('starts neither a revoked nor a closed grant', async () => {
		const revoked = await seedInertGrant(db, { requesterId, requires: [templateId] });
		const closed = await seedInertGrant(db, { requesterId, requires: [templateId] });
		const documentId = await documentCarrying(templateId);
		await db
			.insert(accessGrantDocument)
			.values([revoked, closed].map((grantId) => ({ grantId, documentId })));
		await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, revoked));
		await db.update(accessGrant).set({ closedAt: new Date() }).where(eq(accessGrant.id, closed));
		await accept();

		const { activated } = await activateGrants(db, requesterId, {
			scope: 'person',
			locales: LOCALES,
			now: new Date()
		});

		expect(activated).toEqual([]);
	});

	it('leaves a grant whose acceptance deadline has passed alone', async () => {
		const lapsed = await seedInertGrant(db, { requesterId, requires: [templateId], dueInDays: -1 });
		await db
			.insert(accessGrantDocument)
			.values({ grantId: lapsed, documentId: await documentCarrying(templateId) });
		await accept();

		const { activated } = await activateGrants(db, requesterId, {
			scope: 'person',
			locales: LOCALES,
			now: new Date()
		});

		expect(activated).toEqual([]);
		const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, lapsed));
		expect(row?.expiresAt).toBeNull();
	});
});
