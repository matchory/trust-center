import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
	countItems,
	mayDownload,
	resolveAccess,
	resolveGrant
} from '../../src/lib/server/access/resolve';
import { grantDisplayStates } from '../../src/lib/server/access/display-state';
import { blockedGrants } from '../../src/lib/server/access/blocked';
import { createGroup, setDocumentGroups } from '../../src/lib/server/access/groups';
import { agreementOwed } from '../../src/lib/server/access/agreements';
import { grantState } from '../../src/lib/server/access/grant-state';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantAcceptance,
	accessGrantDocument,
	accessGroup,
	accessRule,
	auditEvent,
	document,
	documentCategory,
	documentFile,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	outboundEmail,
	requester,
	staffUser
} from '../../src/lib/server/db/schema';
import { outstandingAgreements } from '../../src/lib/server/access/agreements';
import { recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { activateGrants } from '../../src/lib/server/nda/activation';
import { grantRequirements, recordRequirements } from '../../src/lib/server/nda/requirements';
import { settleWaitingGrants } from '../../src/lib/server/jobs';
import {
	closeUnacceptedGrants,
	sendAcceptanceReminders,
	sendExpiryReminders
} from '../../src/lib/server/access/expiry';
import { acceptanceScopeSetting, defaultTemplateSetting } from '../../src/lib/server/nda/settings';
import {
	createVersion,
	publishVersion,
	retireVersion,
	setVersionBody
} from '../../src/lib/server/nda/templates';
import {
	BY,
	seedAgreement,
	seedDocument,
	seedDocumentFile,
	seedGrant,
	seedInertGrant,
	seedRequest,
	seedRequester,
	seedRule,
	seedStaff
} from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';

const LOCALES = ['de', 'en'];
const options = { locales: LOCALES };
const owedOptions = { locales: LOCALES, locale: 'en', scope: 'person' as const };

let db: Db;
let close: () => Promise<void>;

const created = {
	grants: [] as string[],
	documents: [] as string[],
	groups: [] as string[],
	requesters: [] as string[],
	staff: [] as string[],
	templates: [] as string[]
};

beforeAll(() => {
	useTestConfig();
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
});

/** Children before parents: the references are RESTRICT. */
afterEach(async () => {
	await db
		.delete(accessGrantAcceptance)
		.where(inArray(accessGrantAcceptance.grantId, created.grants));
	await db.delete(ndaAcceptance).where(inArray(ndaAcceptance.requesterId, created.requesters));
	const people = await db
		.select({ email: requester.email })
		.from(requester)
		.where(inArray(requester.id, created.requesters));
	await db.delete(outboundEmail).where(
		inArray(
			outboundEmail.to,
			people.map((row) => row.email)
		)
	);
	await db.delete(accessGrant).where(inArray(accessGrant.id, created.grants));
	const categories = await db
		.select({ id: document.categoryId })
		.from(document)
		.where(inArray(document.id, created.documents));
	await db.delete(document).where(inArray(document.id, created.documents));
	await db.delete(documentCategory).where(
		inArray(
			documentCategory.id,
			categories.map((row) => row.id)
		)
	);
	await db.delete(accessGroup).where(inArray(accessGroup.id, created.groups));
	await db
		.delete(ndaTemplateVersion)
		.where(inArray(ndaTemplateVersion.templateId, created.templates));
	await db.delete(ndaTemplate).where(inArray(ndaTemplate.id, created.templates));
	await db.delete(requester).where(inArray(requester.id, created.requesters));
	await db.delete(staffUser).where(inArray(staffUser.id, created.staff));
	for (const ids of Object.values(created)) ids.length = 0;
});

afterAll(async () => {
	await close();
});

const short = () => randomUUID().slice(0, 8);

async function agreement() {
	const seeded = await seedAgreement(db, { slug: `live-${short()}`, locales: LOCALES });
	created.templates.push(seeded.templateId);
	return seeded;
}

async function world(
	templateId: string,
	opts: { inert?: boolean; disposition?: 'required' | 'waived' } = {}
) {
	const requesterId = await seedRequester(db);
	created.requesters.push(requesterId);
	const documentId = await seedDocument(db, { slug: `live-doc-${short()}`, tier: 'request' });
	created.documents.push(documentId);
	const groupId = await createGroup(
		db,
		{
			slug: `live-${short()}`,
			position: 0,
			ndaTemplateId: templateId
		},
		BY
	);
	created.groups.push(groupId);
	await setDocumentGroups(db, documentId, [groupId]);

	const grantId = opts.inert
		? await seedInertGrant(db, { requesterId, requires: [] })
		: await seedGrant(db, { requesterId });
	created.grants.push(grantId);
	await db.insert(accessGrantDocument).values({ grantId, documentId });

	const staffId = await seedStaff(db);
	created.staff.push(staffId);
	await recordRequirements(
		db,
		grantId,
		[
			{
				templateId,
				disposition: opts.disposition ?? 'required',
				reason: opts.disposition === 'waived' ? 'on paper' : null
			}
		],
		staffId,
		options
	);

	return { requesterId, documentId, groupId, grantId };
}

type World = Awaited<ReturnType<typeof world>>;

async function moveGroup(groupId: string, ndaTemplateId: string | null) {
	await db.update(accessGroup).set({ ndaTemplateId }).where(eq(accessGroup.id, groupId));
}

async function accept(requesterId: string, seeded: { versionId: string; sha256: string }) {
	await recordAcceptance(db, {
		requesterId,
		versionId: seeded.versionId,
		typedName: 'Julie Moreau',
		sha256: seeded.sha256,
		ip: null,
		ua: null,
		locales: LOCALES
	});
}

const owed = async (requesterId: string) =>
	(await outstandingAgreements(db, await resolveAccess(db, requesterId, options), owedOptions)).map(
		(row) => row.templateId
	);

describe('a group’s agreement changes after the grant was decided', () => {
	it('the list, the accept check and the gate all ask for the new one', async () => {
		const first = await agreement();
		const second = await agreement();
		const { requesterId, documentId, groupId } = await world(first.templateId);
		await accept(requesterId, first);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
		expect(await owed(requesterId)).toEqual([]);

		await moveGroup(groupId, second.templateId);

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
		expect(await owed(requesterId)).toEqual([second.templateId]);
		expect(await agreementOwed(db, requesterId, second.templateId, options)).toBe(true);
		expect(await agreementOwed(db, requesterId, first.templateId, options)).toBe(false);

		await accept(requesterId, second);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
		expect(await owed(requesterId)).toEqual([]);
	});

	it('an inert grant activates on accepting the current agreement, not the recorded one', async () => {
		const recorded = await agreement();
		const current = await agreement();
		const { requesterId, documentId, groupId, grantId } = await world(recorded.templateId, {
			inert: true
		});
		await moveGroup(groupId, current.templateId);
		expect(await owed(requesterId)).toEqual([current.templateId]);

		await accept(requesterId, recorded);
		expect(
			(await activateGrants(db, requesterId, { scope: 'person', locales: LOCALES })).activated
		).toEqual([]);

		await accept(requesterId, current);
		expect(
			(await activateGrants(db, requesterId, { scope: 'person', locales: LOCALES })).activated
		).toEqual([grantId]);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
		expect(await owed(requesterId)).toEqual([]);
	});

	it('the blocked badge names the agreement that stands in the way now', async () => {
		const first = await agreement();
		const broken = await agreement();
		const { groupId, grantId } = await world(first.templateId);
		await retireVersion(db, broken.templateId, broken.versionId);
		expect((await blockedGrants(db, LOCALES)).get(grantId)).toBeUndefined();

		await moveGroup(groupId, broken.templateId);
		expect((await blockedGrants(db, LOCALES)).get(grantId)?.map((row) => row.id)).toEqual([
			broken.templateId
		]);
	});
});

describe('the badge of a running grant one of whose agreements cannot be shown', () => {
	const shown = async (grantId: string) =>
		(await grantDisplayStates(db, [{ id: grantId, state: 'active' }], LOCALES)).get(grantId);

	async function alsoCovers(grantId: string, templateId: string | null) {
		const documentId = await seedDocument(db, { slug: `more-${short()}`, tier: 'request' });
		created.documents.push(documentId);
		const groupId = await createGroup(
			db,
			{ slug: `more-${short()}`, ndaTemplateId: templateId },
			BY
		);
		created.groups.push(groupId);
		await setDocumentGroups(db, documentId, [groupId]);
		await db.insert(accessGrantDocument).values({ grantId, documentId });
		return documentId;
	}

	it('is blocked only while none of its documents can be delivered', async () => {
		const broken = await agreement();
		const { requesterId, grantId } = await world(broken.templateId);
		await retireVersion(db, broken.templateId, broken.versionId);
		expect(await shown(grantId)).toBe('blocked');

		const open = await alsoCovers(grantId, null);
		expect(await mayDownload(db, requesterId, open, options)).toBe(true);
		expect(await shown(grantId)).toBe('active');
		expect((await blockedGrants(db, LOCALES)).get(grantId)?.map((row) => row.id)).toEqual([
			broken.templateId
		]);

		await setPublished(open, false);
		expect(await shown(grantId)).toBe('blocked');
	});

	it('is not blocked while the holder can still accept their way to a document', async () => {
		const broken = await agreement();
		const { grantId } = await world(broken.templateId);
		await retireVersion(db, broken.templateId, broken.versionId);
		await alsoCovers(grantId, (await agreement()).templateId);
		expect(await shown(grantId)).toBe('active');
	});

	it('stays blocked on a grant that has not begun, whatever else it covers', async () => {
		const broken = await agreement();
		const { grantId } = await world(broken.templateId, { inert: true });
		await retireVersion(db, broken.templateId, broken.versionId);
		await alsoCovers(grantId, null);
		const states = await grantDisplayStates(
			db,
			[{ id: grantId, state: 'pending_acceptance' }],
			LOCALES
		);
		expect(states.get(grantId)).toBe('blocked');
	});
});

describe('a waiver', () => {
	it('owes nothing while the mapping asks for what was waived, under every reading', async () => {
		const waivedAgreement = await agreement();
		const other = await agreement();
		const { requesterId, documentId, groupId, grantId } = await world(waivedAgreement.templateId, {
			inert: true,
			disposition: 'waived'
		});

		expect(await owed(requesterId)).toEqual([]);
		expect(await agreementOwed(db, requesterId, waivedAgreement.templateId, options)).toBe(false);
		expect(
			(await activateGrants(db, requesterId, { scope: 'person', locales: LOCALES })).activated
		).toEqual([grantId]);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);

		await moveGroup(groupId, other.templateId);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
		expect(await owed(requesterId)).toEqual([other.templateId]);

		await moveGroup(groupId, waivedAgreement.templateId);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
		expect(await owed(requesterId)).toEqual([]);
	});
});

it('keeps the decision’s rows as its record', async () => {
	const first = await agreement();
	const second = await agreement();
	const { groupId, grantId } = await world(first.templateId);
	await moveGroup(groupId, second.templateId);

	expect((await grantRequirements(db, grantId)).map((row) => row.templateId)).toEqual([
		first.templateId
	]);
});

const activate = (requesterId: string) =>
	activateGrants(db, requesterId, { scope: 'person', locales: LOCALES });

async function setPublished(documentId: string, published: boolean) {
	await db
		.update(document)
		.set({ status: published ? 'published' : 'draft' })
		.where(eq(document.id, documentId));
}

async function grantRow(grantId: string) {
	const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId));
	return row!;
}

const events = (grantId: string) =>
	db
		.select()
		.from(auditEvent)
		.where(and(eq(auditEvent.subjectId, grantId), eq(auditEvent.action, 'access_grant.activated')));

/** One global setting, so whatever stood is put back. */
async function withDefaultAgreement(templateId: string | null, body: () => Promise<void>) {
	const previous = await defaultTemplateSetting.get(db);
	await defaultTemplateSetting.set(db, templateId);
	try {
		await body();
	} finally {
		await defaultTemplateSetting.set(db, previous);
	}
}

async function fileless() {
	const requesterId = await seedRequester(db);
	created.requesters.push(requesterId);
	const documentId = await seedDocument(db, {
		slug: `live-doc-${short()}`,
		tier: 'request',
		file: false
	});
	created.documents.push(documentId);
	const grantId = await seedInertGrant(db, { requesterId, requires: [] });
	created.grants.push(grantId);
	await db.insert(accessGrantDocument).values({ grantId, documentId });
	return { requesterId, documentId, grantId };
}

describe('a term starts only when something can be downloaded', () => {
	it('waits while nothing the grant covers is published, and starts when it is back', async () => {
		const { templateId } = await agreement();
		const { requesterId, documentId, groupId, grantId } = await world(templateId, { inert: true });
		await setPublished(documentId, false);

		expect((await activate(requesterId)).activated).toEqual([]);
		expect((await grantRow(grantId)).expiresAt).toBeNull();

		await setPublished(documentId, true);
		expect(await owed(requesterId)).toEqual([templateId]);
		expect((await activate(requesterId)).activated).toEqual([]);

		await moveGroup(groupId, null);
		expect((await activate(requesterId)).activated).toEqual([grantId]);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
	});

	it('waits while every document is at the nda tier with no default agreement', async () => {
		const first = await agreement();
		const standard = await agreement();
		const { requesterId, documentId, groupId, grantId } = await world(first.templateId, {
			inert: true
		});
		await moveGroup(groupId, null);
		await db.update(document).set({ tier: 'nda' }).where(eq(document.id, documentId));

		await withDefaultAgreement(null, async () => {
			expect((await activate(requesterId)).activated).toEqual([]);
			expect(await owed(requesterId)).toEqual([]);
			expect((await resolveAccess(db, requesterId, options)).documents.waiting).toEqual([]);

			const free = await seedDocument(db, { slug: `live-free-${short()}`, tier: 'request' });
			created.documents.push(free);
			await db.insert(accessGrantDocument).values({ grantId, documentId: free });
			expect((await activate(requesterId)).activated).toEqual([grantId]);
		});

		await withDefaultAgreement(standard.templateId, async () => {
			expect(await owed(requesterId)).toEqual([standard.templateId]);
			await accept(requesterId, standard);
			expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
		});
	});
});

describe('what the portal lists as waiting', () => {
	it('lists nothing of a closed grant, and asks for nothing, whatever its deadline says', async () => {
		const seeded = await agreement();
		const { requesterId, grantId } = await world(seeded.templateId, { inert: true });
		await db.update(accessGrant).set({ closedAt: new Date() }).where(eq(accessGrant.id, grantId));

		expect(await resolveAccess(db, requesterId, options)).toMatchObject({
			documents: { open: [], waiting: [], unavailable: [] },
			owed: []
		});
		expect(await agreementOwed(db, requesterId, seeded.templateId, options)).toBe(false);
	});

	it('lists a document that only lacks its file as unavailable, not as nothing', async () => {
		const { requesterId, documentId } = await fileless();
		expect((await resolveAccess(db, requesterId, options)).documents).toMatchObject({
			waiting: [],
			unavailable: [documentId]
		});

		await seedDocumentFile(db, documentId);
		await activate(requesterId);
		expect((await resolveAccess(db, requesterId, options)).documents).toMatchObject({
			waiting: [],
			unavailable: []
		});
	});

	it('keeps a document an active grant lost to a new agreement, beside the ones still open', async () => {
		const later = await agreement();
		const { requesterId, documentId, groupId, grantId } = await world(later.templateId, {
			disposition: 'waived'
		});
		const open = await seedDocument(db, { slug: `live-open-${short()}`, tier: 'request' });
		created.documents.push(open);
		await db.insert(accessGrantDocument).values({ grantId, documentId: open });
		expect((await resolveAccess(db, requesterId, options)).documents.waiting).toEqual([]);

		const newer = await agreement();
		await moveGroup(groupId, newer.templateId);
		expect((await resolveAccess(db, requesterId, options)).documents.waiting).toEqual([documentId]);
		expect(await mayDownload(db, requesterId, open, options)).toBe(true);

		await accept(requesterId, newer);
		expect((await resolveAccess(db, requesterId, options)).documents.waiting).toEqual([]);
	});

	it('lists every document of a grant whose term has not started', async () => {
		const { templateId } = await agreement();
		const { requesterId, documentId, grantId } = await world(templateId, { inert: true });
		const free = await seedDocument(db, { slug: `live-free-${short()}`, tier: 'request' });
		created.documents.push(free);
		await db.insert(accessGrantDocument).values({ grantId, documentId: free });

		expect((await resolveAccess(db, requesterId, options)).documents.waiting.sort()).toEqual(
			[documentId, free].sort()
		);
	});
});

describe('the activation event', () => {
	it('is written once, by the call that started the term, and says why', async () => {
		const seededAgreement = await agreement();
		const { requesterId, grantId } = await world(seededAgreement.templateId, { inert: true });
		await accept(requesterId, seededAgreement);

		const both = await Promise.all([activate(requesterId), activate(requesterId)]);
		expect(both.flatMap((result) => result.activated)).toEqual([grantId]);
		await activate(requesterId);

		expect(await events(grantId)).toMatchObject([
			{
				actorType: 'system',
				actorId: null,
				ip: null,
				ua: null,
				meta: {
					termDays: 30,
					reason: 'agreements_accepted',
					templateIds: [seededAgreement.templateId]
				}
			}
		]);
	});

	it('says so when no agreement is needed', async () => {
		const { templateId } = await agreement();
		const { requesterId, grantId } = await world(templateId, {
			inert: true,
			disposition: 'waived'
		});
		await activate(requesterId);
		expect(await events(grantId)).toMatchObject([
			{ meta: { reason: 'no_agreement_needed', templateIds: [] } }
		]);
	});
});

describe('the job, around the acceptance deadline', () => {
	const DAY = 86_400_000;
	const settle = (overrides: { dueDays?: number } = {}) =>
		settleWaitingGrants(db, {
			reminderDays: 3,
			dueDays: 14,
			locales: LOCALES,
			baseUrl: 'https://trust.example',
			linkTtlMinutes: 30,
			...overrides
		});
	const direct = async () => {
		await sendAcceptanceReminders(db, { reminderDays: 3, locales: LOCALES });
		await closeUnacceptedGrants(db, { locales: LOCALES });
	};

	async function due(grantId: string, inDays: number) {
		await db
			.update(accessGrant)
			.set({ acceptanceDueAt: new Date(Date.now() + inDays * DAY) })
			.where(eq(accessGrant.id, grantId));
	}

	async function mails(requesterId: string) {
		const [person] = await db.select().from(requester).where(eq(requester.id, requesterId));
		return db.select().from(outboundEmail).where(eq(outboundEmail.to, person!.email));
	}

	for (const [when, inDays] of [
		['soon', 1],
		['just past', -0.1]
	] as const) {
		it(`starts a grant that stopped asking for anything, its deadline ${when}`, async () => {
			const { templateId } = await agreement();
			const { requesterId, groupId, grantId } = await world(templateId, { inert: true });
			await moveGroup(groupId, null);
			await due(grantId, inDays);

			await direct();
			expect(await mails(requesterId)).toEqual([]);
			expect((await grantRow(grantId)).closedAt).toBeNull();

			await settle();
			const started = await grantRow(grantId);
			expect(started.expiresAt).not.toBeNull();
			expect(await events(grantId)).toHaveLength(1);
			await settle();
			expect(await mails(requesterId)).toMatchObject([
				{
					template: 'access_started',
					locale: 'de',
					payload: {
						documentCount: 1,
						expiresAt: started.expiresAt!.toISOString().slice(0, 10),
						linkTtlMinutes: 30,
						url: expect.stringMatching(/^https:\/\/trust\.example\/de\/access\/verify\?token=.+/)
					}
				}
			]);
		});

		it(`keeps an approval that can deliver nothing, its deadline ${when}`, async () => {
			const seededAgreement = await agreement();
			const { requesterId, documentId, grantId } = await world(seededAgreement.templateId, {
				inert: true
			});
			await setPublished(documentId, false);
			await due(grantId, inDays);
			await db
				.update(accessGrant)
				.set({ acceptanceReminderSentAt: new Date() })
				.where(eq(accessGrant.id, grantId));

			await settle();
			const kept = await grantRow(grantId);
			expect(kept).toMatchObject({
				closedAt: null,
				expiresAt: null,
				acceptanceReminderSentAt: null
			});
			expect(kept.acceptanceDueAt!.getTime()).toBeGreaterThan(Date.now() + 13 * DAY);
			expect(await mails(requesterId)).toEqual([]);

			await setPublished(documentId, true);
			expect(await owed(requesterId)).toEqual([seededAgreement.templateId]);
			await accept(requesterId, seededAgreement);
			expect((await activate(requesterId)).activated).toEqual([grantId]);
		});
	}

	it('waits for a published document’s file, and says so in the console', async () => {
		const { requesterId, documentId, grantId } = await fileless();
		await due(grantId, 1);

		await settle();
		expect(await grantRow(grantId)).toMatchObject({ expiresAt: null, closedAt: null });
		expect(await mails(requesterId)).toEqual([]);
		const shown = await grantDisplayStates(
			db,
			[{ id: grantId, state: 'pending_acceptance' }],
			LOCALES
		);
		expect(shown.get(grantId)).toBe('undeliverable');

		await seedDocumentFile(db, documentId);
		await settle();
		expect((await grantRow(grantId)).expiresAt).not.toBeNull();
		expect(await mails(requesterId)).toMatchObject([
			{ template: 'access_started', payload: { documentCount: 1 } }
		]);
	});

	it('still asks for the agreement of a document whose file is missing', async () => {
		const { templateId } = await agreement();
		const { requesterId, documentId } = await world(templateId, { inert: true });
		await db.delete(documentFile).where(eq(documentFile.documentId, documentId));
		expect(await owed(requesterId)).toEqual([templateId]);
	});

	it('counts for a mail only the documents that have a file', async () => {
		const { templateId } = await agreement();
		const { requesterId, grantId } = await world(templateId, { disposition: 'waived' });
		const missing = await seedDocument(db, {
			slug: `live-doc-${short()}`,
			tier: 'request',
			file: false
		});
		created.documents.push(missing);
		await db.insert(accessGrantDocument).values({ grantId, documentId: missing });

		expect(countItems(await resolveGrant(db, grantId, options)).open.documentCount).toBe(1);
		expect(countItems(await resolveGrant(db, grantId, options)).covered.documentCount).toBe(1);

		await db
			.delete(accessGrantDocument)
			.where(
				and(eq(accessGrantDocument.grantId, grantId), eq(accessGrantDocument.documentId, missing))
			);
		const ungated = await seedGrant(db, { requesterId });
		created.grants.push(ungated);
		await db.insert(accessGrantDocument).values({ grantId: ungated, documentId: missing });
		expect(countItems(await resolveGrant(db, ungated, options)).open.documentCount).toBe(0);
	});

	it('neither keeps nor starts access for somebody who was erased', async () => {
		const { templateId } = await agreement();
		const { requesterId, groupId, grantId } = await world(templateId, { inert: true });
		await moveGroup(groupId, null);
		await due(grantId, 1);
		const before = await grantRow(grantId);
		await db.update(requester).set({ purgedAt: new Date() }).where(eq(requester.id, requesterId));

		await settle();
		expect(await grantRow(grantId)).toEqual(before);
	});

	it.each([
		['could have started', async (w: World) => moveGroup(w.groupId, null)],
		['could deliver nothing', async (w: World) => setPublished(w.documentId, false)],
		['was waiting on them', async () => {}]
	])('closes a passed approval of somebody erased that %s', async (_what, arrange) => {
		const { templateId } = await agreement();
		const waiting = await world(templateId, { inert: true });
		await arrange(waiting);
		await due(waiting.grantId, -0.1);
		await db
			.update(requester)
			.set({ purgedAt: new Date() })
			.where(eq(requester.id, waiting.requesterId));

		await settle();
		expect(await grantRow(waiting.grantId)).toMatchObject({
			expiresAt: null,
			closedAt: expect.any(Date)
		});
		const shown = await grantDisplayStates(
			db,
			[{ id: waiting.grantId, state: 'unaccepted' }],
			LOCALES
		);
		expect(shown.get(waiting.grantId)).toBe('unaccepted');
	});

	async function purgedDuring(requesterId: string, run: () => Promise<unknown>) {
		let reached!: () => void;
		const locked = new Promise<void>((resolve) => (reached = resolve));
		const purge = db.transaction(async (tx) => {
			await tx.select().from(requester).where(eq(requester.id, requesterId)).for('update');
			reached();
			// Long enough for the run to read its candidates and stop at this person's lock.
			await new Promise((resolve) => setTimeout(resolve, 1000));
			await tx.update(requester).set({ purgedAt: new Date() }).where(eq(requester.id, requesterId));
		});
		await locked;
		await Promise.all([purge, run()]);
	}

	it('starts nothing and mails nobody who is erased while it runs', async () => {
		const { templateId } = await agreement();
		const ready = await world(templateId, { inert: true, disposition: 'waived' });
		await purgedDuring(ready.requesterId, settle);
		expect((await grantRow(ready.grantId)).expiresAt).toBeNull();
		expect(await mails(ready.requesterId)).toEqual([]);

		const asked = await world(templateId, { inert: true });
		await due(asked.grantId, 1);
		await purgedDuring(asked.requesterId, () =>
			sendAcceptanceReminders(db, { reminderDays: 3, locales: LOCALES })
		);
		expect(await mails(asked.requesterId)).toEqual([]);

		const ending = await world(templateId, { disposition: 'waived' });
		await db
			.update(accessGrant)
			.set({ expiresAt: new Date(Date.now() + DAY) })
			.where(eq(accessGrant.id, ending.grantId));
		await purgedDuring(ending.requesterId, () =>
			sendExpiryReminders(db, { reminderDays: 3, locales: LOCALES })
		);
		expect(await mails(ending.requesterId)).toEqual([]);
	});

	it('does not hold a holder to an agreement with no version in force', async () => {
		const broken = await agreement();
		const { requesterId, grantId } = await world(broken.templateId, { inert: true });
		await retireVersion(db, broken.templateId, broken.versionId);
		await due(grantId, -0.1);

		await settle();
		expect(await grantRow(grantId)).toMatchObject({ closedAt: null, expiresAt: null });
		expect(await mails(requesterId)).toEqual([]);
	});

	it('still reminds about an agreement they can accept, and closes at the deadline', async () => {
		const { templateId } = await agreement();
		const { requesterId, grantId } = await world(templateId, { inert: true });
		await due(grantId, 1);
		await settle();
		expect((await mails(requesterId)).map((mail) => mail.template)).toEqual([
			'acceptance_expiring'
		]);

		await due(grantId, -0.1);
		await settle();
		expect((await grantRow(grantId)).closedAt).not.toBeNull();
	});

	it('closes a lapsed grant whose agreement was accepted only afterwards, through another', async () => {
		const seededAgreement = await agreement();
		const {
			requesterId,
			documentId,
			grantId: lapsed
		} = await world(seededAgreement.templateId, {
			inert: true
		});
		const later = await seedInertGrant(db, { requesterId, requires: [] });
		created.grants.push(later);
		await db.insert(accessGrantDocument).values({ grantId: later, documentId });
		await due(lapsed, -0.1);

		await accept(requesterId, seededAgreement);
		expect((await activate(requesterId)).activated).toEqual([later]);

		await settle();
		await settle();
		expect(await grantRow(lapsed)).toMatchObject({ expiresAt: null });
		expect((await grantRow(lapsed)).closedAt).not.toBeNull();
		expect(await events(lapsed)).toEqual([]);
	});

	it('leaves the holder the reminder window even when the acceptance window is shorter', async () => {
		const { templateId } = await agreement();
		const { documentId, grantId } = await world(templateId, { inert: true });
		await setPublished(documentId, false);
		await due(grantId, 1);

		await settle({ dueDays: 2 });
		const moved = await grantRow(grantId);
		expect(moved.acceptanceDueAt!.getTime()).toBeGreaterThan(Date.now() + 3 * DAY);
		await settle({ dueDays: 2 });
		expect(await grantRow(grantId)).toEqual(moved);
	});

	it('goes on with everybody else when one requester’s grant cannot be started', async () => {
		const free = await agreement();
		const stuck = await world(free.templateId, { inert: true, disposition: 'waived' });
		const fine = await world(free.templateId, { inert: true, disposition: 'waived' });
		const asked = await world(free.templateId, { inert: true });
		// No date can hold this term, so starting the grant throws.
		await db
			.update(accessGrant)
			.set({ termDays: 2_000_000_000 })
			.where(eq(accessGrant.id, stuck.grantId));
		await due(asked.grantId, 1);

		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await settle();
			expect(logged.mock.calls.flat().join(' ')).toContain(stuck.requesterId);
		} finally {
			logged.mockRestore();
		}
		expect((await grantRow(stuck.grantId)).expiresAt).toBeNull();
		expect((await grantRow(fine.grantId)).expiresAt).not.toBeNull();
		expect((await mails(asked.requesterId)).map((mail) => mail.template)).toEqual([
			'acceptance_expiring'
		]);
	});

	async function acceptedAt(
		requesterId: string,
		seeded: { versionId: string; sha256: string },
		daysAgo: number
	) {
		await accept(requesterId, seeded);
		await db
			.update(ndaAcceptance)
			.set({ acceptedAt: new Date(Date.now() - daysAgo * DAY) })
			.where(
				and(
					eq(ndaAcceptance.requesterId, requesterId),
					eq(ndaAcceptance.versionId, seeded.versionId)
				)
			);
	}

	async function withDomainScope(body: () => Promise<void>) {
		const previous = await acceptanceScopeSetting.get(db);
		const ruleId = await seedRule(db, { pattern: 'fixture.example', priority: 1, tiers: [] });
		await acceptanceScopeSetting.set(db, 'domain');
		try {
			await body();
		} finally {
			await acceptanceScopeSetting.set(db, previous);
			await db.delete(accessRule).where(eq(accessRule.id, ruleId));
		}
	}

	async function colleague(): Promise<string> {
		const id = await seedRequester(db);
		created.requesters.push(id);
		return id;
	}

	it('starts a grant accepted in time, the term counted from the start', async () => {
		const seededAgreement = await agreement();
		const { requesterId, grantId } = await world(seededAgreement.templateId, { inert: true });
		await due(grantId, -1);
		await acceptedAt(requesterId, seededAgreement, 2);

		await settle();
		const started = await grantRow(grantId);
		expect(started.closedAt).toBeNull();
		expect(started.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 29.9 * DAY);
	});

	it('starts it on the holder’s own visit too, before any job ran', async () => {
		const seededAgreement = await agreement();
		const { requesterId, grantId } = await world(seededAgreement.templateId, { inert: true });
		await due(grantId, -1);
		await acceptedAt(requesterId, seededAgreement, 2);
		expect((await activate(requesterId)).activated).toEqual([grantId]);
	});

	it('neither closes nor starts one accepted in time that waits on an agreement nobody can accept', async () => {
		const first = await agreement();
		const broken = await agreement();
		const { requesterId, documentId, groupId, grantId } = await world(first.templateId, {
			inert: true
		});
		const second = await createGroup(
			db,
			{
				slug: `live-${short()}`,
				position: 0,
				ndaTemplateId: broken.templateId
			},
			BY
		);
		created.groups.push(second);
		await setDocumentGroups(db, documentId, [groupId, second]);
		await retireVersion(db, broken.templateId, broken.versionId);
		await due(grantId, -1);
		await acceptedAt(requesterId, first, 2);

		await settle();
		const kept = await grantRow(grantId);
		expect(kept).toMatchObject({ closedAt: null, expiresAt: null });
		expect(kept.acceptanceDueAt!.getTime()).toBeGreaterThan(Date.now());
	});

	it('closes one where the first came too late, whatever the second is', async () => {
		const first = await agreement();
		const broken = await agreement();
		const { requesterId, documentId, groupId, grantId } = await world(first.templateId, {
			inert: true
		});
		const second = await createGroup(
			db,
			{
				slug: `live-${short()}`,
				position: 0,
				ndaTemplateId: broken.templateId
			},
			BY
		);
		created.groups.push(second);
		await setDocumentGroups(db, documentId, [groupId, second]);
		await retireVersion(db, broken.templateId, broken.versionId);
		await due(grantId, -1);
		await acceptedAt(requesterId, first, 0.5);

		await settle();
		expect((await grantRow(grantId)).closedAt).not.toBeNull();
	});

	it('closes one whose agreement got a new version after the deadline', async () => {
		const seededAgreement = await agreement();
		const { requesterId, grantId } = await world(seededAgreement.templateId, { inert: true });
		await due(grantId, -1);
		await acceptedAt(requesterId, seededAgreement, 2);
		const { versionId } = await createVersion(db, seededAgreement.templateId);
		for (const locale of LOCALES) await setVersionBody(db, versionId, locale, '# Zwei');
		await publishVersion(db, versionId, LOCALES);

		await settle();
		expect(await grantRow(grantId)).toMatchObject({ expiresAt: null });
		expect((await grantRow(grantId)).closedAt).not.toBeNull();
	});

	it('counts a colleague’s acceptance in time, even when a later one exists', async () => {
		await withDomainScope(async () => {
			const seededAgreement = await agreement();
			const { requesterId, grantId } = await world(seededAgreement.templateId, { inert: true });
			await due(grantId, -1);
			// The late one first, so a read without an order meets it first.
			await acceptedAt(await colleague(), seededAgreement, 0.5);
			await acceptedAt(await colleague(), seededAgreement, 2);

			await settle();
			expect((await grantRow(grantId)).expiresAt).not.toBeNull();
			expect((await mails(requesterId)).map((mail) => mail.template)).toEqual(['access_started']);
		});
	});

	it('does not count a colleague’s late acceptance, nor any under person scope', async () => {
		const seededAgreement = await agreement();
		await withDomainScope(async () => {
			const { grantId } = await world(seededAgreement.templateId, { inert: true });
			await due(grantId, -1);
			await acceptedAt(await colleague(), seededAgreement, 0.5);
			await settle();
			expect((await grantRow(grantId)).closedAt).not.toBeNull();
		});

		const { grantId } = await world(seededAgreement.templateId, { inert: true });
		await due(grantId, -1);
		await acceptedAt(await colleague(), seededAgreement, 2);
		await settle();
		expect((await grantRow(grantId)).closedAt).not.toBeNull();
	});

	it('writes the approval mail when the grant answered a request', async () => {
		const { templateId } = await agreement();
		const { requesterId, grantId } = await world(templateId, {
			inert: true,
			disposition: 'waived'
		});
		const requestId = await seedRequest(db, { requesterId });
		await db.update(accessGrant).set({ requestId }).where(eq(accessGrant.id, grantId));

		await settle();
		const { expiresAt } = await grantRow(grantId);
		expect(await mails(requesterId)).toMatchObject([
			{
				template: 'request_approved',
				payload: { documentCount: 1, expiresAt: expiresAt!.toISOString().slice(0, 10) }
			}
		]);
	});
});

describe('an agreement with no version in force', () => {
	for (const inert of [false, true]) {
		it(`asks nobody for anything, on ${inert ? 'a waiting' : 'an active'} grant`, async () => {
			const broken = await agreement();
			const { requesterId, documentId, grantId } = await world(broken.templateId, { inert });
			const free = await seedDocument(db, { slug: `live-free-${short()}`, tier: 'request' });
			created.documents.push(free);
			await db.insert(accessGrantDocument).values({ grantId, documentId: free });
			await retireVersion(db, broken.templateId, broken.versionId);

			expect(await owed(requesterId)).toEqual([]);
			expect(await agreementOwed(db, requesterId, broken.templateId, options)).toBe(false);
			const held = (await resolveAccess(db, requesterId, options)).documents;
			expect(held.waiting).toEqual([]);
			expect(held.unavailable.sort()).toEqual((inert ? [documentId, free] : [documentId]).sort());
			expect(await mayDownload(db, requesterId, free, options)).toBe(!inert);
		});
	}

	it('keeps a document unavailable while one of its two agreements cannot be accepted', async () => {
		const good = await agreement();
		const broken = await agreement();
		const { requesterId, documentId, groupId } = await world(good.templateId);
		const second = await createGroup(
			db,
			{
				slug: `live-${short()}`,
				position: 0,
				ndaTemplateId: broken.templateId
			},
			BY
		);
		created.groups.push(second);
		await setDocumentGroups(db, documentId, [groupId, second]);
		await retireVersion(db, broken.templateId, broken.versionId);

		expect(await owed(requesterId)).toEqual([good.templateId]);
		expect((await resolveAccess(db, requesterId, options)).documents).toMatchObject({
			waiting: [],
			unavailable: [documentId]
		});
	});
});

describe('what the console says about a grant', () => {
	const shown = async (grantId: string) =>
		(
			await grantDisplayStates(
				db,
				[{ id: grantId, state: grantState(await grantRow(grantId), new Date()) }],
				LOCALES
			)
		).get(grantId);

	it('says "waiting for agreement" only of a grant its holder can sign for', async () => {
		const seededAgreement = await agreement();
		const { requesterId, documentId, groupId, grantId } = await world(seededAgreement.templateId, {
			inert: true
		});
		expect(await shown(grantId)).toBe('pending_acceptance');

		await setPublished(documentId, false);
		expect(await shown(grantId)).toBe('undeliverable');
		await setPublished(documentId, true);

		await moveGroup(groupId, null);
		expect(await shown(grantId)).toBe('ready');
		await db
			.update(accessGrant)
			.set({ acceptanceDueAt: new Date(Date.now() - 1000) })
			.where(eq(accessGrant.id, grantId));
		expect(await shown(grantId)).toBe('ready');
		await moveGroup(groupId, seededAgreement.templateId);
		expect(await shown(grantId)).toBe('unaccepted');
		await moveGroup(groupId, null);
		await activate(requesterId);
		expect(await shown(grantId)).toBe('active');

		await moveGroup(groupId, seededAgreement.templateId);
		await retireVersion(db, seededAgreement.templateId, seededAgreement.versionId);
		expect(await shown(grantId)).toBe('blocked');
	});
});
