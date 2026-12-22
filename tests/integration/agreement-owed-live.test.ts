import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { grantDisplayStates } from '../../src/lib/server/access/display-state';
import { blockedGrants } from '../../src/lib/server/access/blocked';
import { createGroup, setDocumentGroups } from '../../src/lib/server/access/groups';
import {
	agreementOwed,
	grantState,
	heldBackDocuments,
	mayDownload
} from '../../src/lib/server/access/grants';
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
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	outboundEmail,
	requester,
	staffUser
} from '../../src/lib/server/db/schema';
import { outstandingAgreements, recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { activateGrants } from '../../src/lib/server/nda/activation';
import { grantRequirements, recordRequirements } from '../../src/lib/server/nda/requirements';
import { settleWaitingGrants } from '../../src/lib/server/jobs';
import {
	closeUnacceptedGrants,
	sendAcceptanceReminders,
	sendExpiryReminders
} from '../../src/lib/server/access/expiry';
import {
	acceptanceScope,
	defaultTemplateId,
	setAcceptanceScope,
	setDefaultTemplateId
} from '../../src/lib/server/nda/settings';
import {
	createVersion,
	publishVersion,
	retireVersion,
	setVersionBody
} from '../../src/lib/server/nda/templates';
import {
	seedAgreement,
	seedDocument,
	seedGrant,
	seedInertGrant,
	seedRequest,
	seedRequester,
	seedRule,
	seedStaff
} from '../setup/fixtures';

/**
 * AGREEMENT-OWED-VS-GATE, decided 2026-12-22: the current mapping wins
 * everywhere. What the requester is asked to sign, whether `agreementOwed` lets
 * them, what activates an inert grant, the console's blocked badge and the
 * download gate all follow each document's current group agreement, and a
 * recorded waiver holds wherever the mapping still asks for the agreement it
 * waived. These cases move the mapping after the decision and ask all of them.
 */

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
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
});

/** Children before parents; each RESTRICT is the reason for its place, as in nda-delivery. */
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

/**
 * A requester, a request-tier document in a group carrying `templateId`, and a
 * grant naming the document: active unless `inert`, recording `templateId` as
 * the decision left it.
 */
async function world(
	templateId: string,
	opts: { inert?: boolean; disposition?: 'required' | 'waived' } = {}
) {
	const requesterId = await seedRequester(db);
	created.requesters.push(requesterId);
	const documentId = await seedDocument(db, { slug: `live-doc-${short()}`, tier: 'request' });
	created.documents.push(documentId);
	const groupId = await createGroup(db, {
		slug: `live-${short()}`,
		position: 0,
		ndaTemplateId: templateId
	});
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
	(await outstandingAgreements(db, requesterId, owedOptions)).map((row) => row.templateId);

describe('a group’s agreement changes after the grant was decided', () => {
	it('the list, the accept check and the gate all ask for the new one', async () => {
		const first = await agreement();
		const second = await agreement();
		const { requesterId, documentId, groupId } = await world(first.templateId);
		await accept(requesterId, first);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
		expect(await owed(requesterId)).toEqual([]);

		await moveGroup(groupId, second.templateId);

		// The gate narrows at once, and every other reading agrees with it: the
		// recorded `required` row for the first agreement no longer decides anything.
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

	/** Another published document in the grant's scope, behind `templateId` or nothing. */
	async function alsoCovers(grantId: string, templateId: string | null) {
		const documentId = await seedDocument(db, { slug: `more-${short()}`, tier: 'request' });
		created.documents.push(documentId);
		const groupId = await createGroup(db, { slug: `more-${short()}`, ndaTemplateId: templateId });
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

		// One that asks for nothing: the holder downloads it, so the grant works.
		const open = await alsoCovers(grantId, null);
		expect(await mayDownload(db, requesterId, open, options)).toBe(true);
		expect(await shown(grantId)).toBe('active');
		// The problem is still named, for the notice and the Overview.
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

		// A waiver is of one agreement: a document moved behind another asks for
		// that one, from the gate and the list alike (narrowing only).
		await moveGroup(groupId, other.templateId);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
		expect(await owed(requesterId)).toEqual([other.templateId]);

		// And moved back, the waiver holds again everywhere.
		await moveGroup(groupId, waivedAgreement.templateId);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
		expect(await owed(requesterId)).toEqual([]);
	});
});

it('keeps the decision’s rows as its record', async () => {
	// Nothing reads them to decide any more, but they say what was required or
	// waived when the grant was decided, and the console's grant page shows them.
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

/** The deployment's default is one global setting, so whatever stood is put back. */
async function withDefaultAgreement(templateId: string | null, body: () => Promise<void>) {
	const previous = await defaultTemplateId(db);
	await setDefaultTemplateId(db, templateId);
	try {
		await body();
	} finally {
		await setDefaultTemplateId(db, previous);
	}
}

describe('a term starts only when something can be downloaded', () => {
	it('waits while nothing the grant covers is published, and starts when it is back', async () => {
		const { templateId } = await agreement();
		const { requesterId, documentId, groupId, grantId } = await world(templateId, { inert: true });
		await setPublished(documentId, false);

		expect((await activate(requesterId)).activated).toEqual([]);
		expect((await grantRow(grantId)).expiresAt).toBeNull();

		// Back, and still asking for the agreement: owed as before.
		await setPublished(documentId, true);
		expect(await owed(requesterId)).toEqual([templateId]);
		expect((await activate(requesterId)).activated).toEqual([]);

		// Back, and asking for nothing: now there is something to open.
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
			// No agreement would open it, so it is not listed as waiting on one.
			expect((await heldBackDocuments(db, requesterId, options)).waiting).toEqual([]);

			// One document that can be opened is enough.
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
	it('keeps a document an active grant lost to a new agreement, beside the ones still open', async () => {
		const later = await agreement();
		const { requesterId, documentId, groupId, grantId } = await world(later.templateId, {
			disposition: 'waived'
		});
		const open = await seedDocument(db, { slug: `live-open-${short()}`, tier: 'request' });
		created.documents.push(open);
		await db.insert(accessGrantDocument).values({ grantId, documentId: open });
		expect((await heldBackDocuments(db, requesterId, options)).waiting).toEqual([]);

		const newer = await agreement();
		await moveGroup(groupId, newer.templateId);
		expect((await heldBackDocuments(db, requesterId, options)).waiting).toEqual([documentId]);
		expect(await mayDownload(db, requesterId, open, options)).toBe(true);

		await accept(requesterId, newer);
		expect((await heldBackDocuments(db, requesterId, options)).waiting).toEqual([]);
	});

	it('lists every document of a grant whose term has not started', async () => {
		const { templateId } = await agreement();
		const { requesterId, documentId, grantId } = await world(templateId, { inert: true });
		const free = await seedDocument(db, { slug: `live-free-${short()}`, tier: 'request' });
		created.documents.push(free);
		await db.insert(accessGrantDocument).values({ grantId, documentId: free });

		expect((await heldBackDocuments(db, requesterId, options)).waiting.sort()).toEqual(
			[documentId, free].sort()
		);
	});
});

describe('the activation event', () => {
	it('is written once, by the call that started the term, and says why', async () => {
		const seededAgreement = await agreement();
		const { requesterId, grantId } = await world(seededAgreement.templateId, { inert: true });
		await accept(requesterId, seededAgreement);

		// Two at once, as a page load and the job may be: one of them starts it.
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

			// Neither of the two acts on it by itself, whatever ran before them.
			await direct();
			expect(await mails(requesterId)).toEqual([]);
			expect((await grantRow(grantId)).closedAt).toBeNull();

			await settle();
			const started = await grantRow(grantId);
			expect(started.expiresAt).not.toBeNull();
			expect(await events(grantId)).toHaveLength(1);
			// Told once: their last mail may have said the documents stay closed.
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

			// The document comes back asking for the agreement, and is in time.
			await setPublished(documentId, true);
			expect(await owed(requesterId)).toEqual([seededAgreement.templateId]);
			await accept(requesterId, seededAgreement);
			expect((await activate(requesterId)).activated).toEqual([grantId]);
		});
	}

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

	// Nobody will ever take it up, so its deadline ends it, whether it could
	// have started, had nothing to deliver, or was waiting on them.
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

	/** Erases somebody after the job has read its list, and before it reaches them. */
	async function purgedDuring(requesterId: string, run: () => Promise<unknown>) {
		let reached!: () => void;
		const locked = new Promise<void>((resolve) => (reached = resolve));
		const purge = db.transaction(async (tx) => {
			await tx.select().from(requester).where(eq(requester.id, requesterId)).for('update');
			reached();
			// Long enough for the run to read its candidates, which this lock does
			// not hold up, and to arrive at this person, which it does.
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
		// Out of the window again, so the next run has nothing to rewrite.
		await settle({ dueDays: 2 });
		expect(await grantRow(grantId)).toEqual(moved);
	});

	it('goes on with everybody else when one requester’s grant cannot be started', async () => {
		const free = await agreement();
		const stuck = await world(free.templateId, { inert: true, disposition: 'waived' });
		const fine = await world(free.templateId, { inert: true, disposition: 'waived' });
		const asked = await world(free.templateId, { inert: true });
		// A term no date can hold: starting it throws.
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

	/** As if accepted `daysAgo`: the deadline is judged by when, not by whether. */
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

	/** Under domain scope, with a rule saying the fixtures' domain is one company. */
	async function withDomainScope(body: () => Promise<void>) {
		const previous = await acceptanceScope(db);
		const ruleId = await seedRule(db, { pattern: 'fixture.example', priority: 1, tiers: [] });
		await setAcceptanceScope(db, 'domain');
		try {
			await body();
		} finally {
			await setAcceptanceScope(db, previous);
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
		const second = await createGroup(db, {
			slug: `live-${short()}`,
			position: 0,
			ndaTemplateId: broken.templateId
		});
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
		const second = await createGroup(db, {
			slug: `live-${short()}`,
			position: 0,
			ndaTemplateId: broken.templateId
		});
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
			// The late one is written first, so a read without an order meets it first.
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
			const held = await heldBackDocuments(db, requesterId, options);
			expect(held.waiting).toEqual([]);
			// A waiting grant is held back whole; an active one still delivers the rest.
			expect(held.unavailable.sort()).toEqual((inert ? [documentId, free] : [documentId]).sort());
			expect(await mayDownload(db, requesterId, free, options)).toBe(!inert);
		});
	}

	it('keeps a document unavailable while one of its two agreements cannot be accepted', async () => {
		const good = await agreement();
		const broken = await agreement();
		const { requesterId, documentId, groupId } = await world(good.templateId);
		const second = await createGroup(db, {
			slug: `live-${short()}`,
			position: 0,
			ndaTemplateId: broken.templateId
		});
		created.groups.push(second);
		await setDocumentGroups(db, documentId, [groupId, second]);
		await retireVersion(db, broken.templateId, broken.versionId);

		// The first is still asked for; accepting it would not open the document.
		expect(await owed(requesterId)).toEqual([good.templateId]);
		expect(await heldBackDocuments(db, requesterId, options)).toEqual({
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
		// Past its deadline and not ended by the job yet, the badge says what the
		// job will do, by the same rule.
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
