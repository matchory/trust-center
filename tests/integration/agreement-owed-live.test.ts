import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { blockedGrants } from '../../src/lib/server/access/blocked';
import { createGroup, setDocumentGroups, updateGroup } from '../../src/lib/server/access/groups';
import { agreementOwed, mayDownload } from '../../src/lib/server/access/grants';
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
import { outstandingAgreements, recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { activateGrants } from '../../src/lib/server/nda/activation';
import { grantRequirements, recordRequirements } from '../../src/lib/server/nda/requirements';
import { retireVersion } from '../../src/lib/server/nda/templates';
import {
	seedAgreement,
	seedDocument,
	seedGrant,
	seedInertGrant,
	seedRequester,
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

async function moveGroup(groupId: string, templateId: string) {
	await updateGroup(db, groupId, {
		slug: `live-${short()}`,
		position: 0,
		ndaTemplateId: templateId
	});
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
		expect(await agreementOwed(db, requesterId, second.templateId)).toBe(true);
		expect(await agreementOwed(db, requesterId, first.templateId)).toBe(false);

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

describe('a waiver', () => {
	it('owes nothing while the mapping asks for what was waived, under every reading', async () => {
		const waivedAgreement = await agreement();
		const other = await agreement();
		const { requesterId, documentId, groupId, grantId } = await world(waivedAgreement.templateId, {
			inert: true,
			disposition: 'waived'
		});

		expect(await owed(requesterId)).toEqual([]);
		expect(await agreementOwed(db, requesterId, waivedAgreement.templateId)).toBe(false);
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
