import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	createGroup,
	setDocumentGroups,
	setGroupAgreement
} from '../../src/lib/server/access/groups';
import { grantedDocuments } from '../../src/lib/server/access/grants';
import { mayDownload } from '../../src/lib/server/access/resolve';
import { setGrantTiers } from '../../src/lib/server/access/scope';
import {
	accessGrant,
	accessGrantAcceptance,
	accessGroup,
	document,
	documentCategory,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateBody,
	ndaTemplateVersion,
	requester,
	setting,
	staffUser
} from '../../src/lib/server/db/schema';
import { recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { recordRequirements } from '../../src/lib/server/nda/requirements';
import { acceptanceScopeSetting, defaultTemplateSetting } from '../../src/lib/server/nda/settings';
import { createVersion, publishVersion, setVersionBody } from '../../src/lib/server/nda/templates';
import {
	BY,
	seedAgreement,
	seedDocument,
	seedGrant,
	seedRequester,
	seedStaff
} from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';

const LOCALES = ['de', 'en'];
const options = { locales: LOCALES };

let db: Db;
let close: () => Promise<void>;

let requesterId: string;
let staffId: string;
let documentId: string;
let grantId: string;
let groupId: string;
let acme: string;
let acmeVersionId: string;
let acmeSha: string;

beforeAll(() => {
	useTestConfig();
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

const created = {
	grants: [] as string[],
	documents: [] as string[],
	groups: [] as string[],
	requesters: [] as string[],
	staff: [] as string[],
	templates: [] as string[]
};

async function newAgreement(
	slug: string
): Promise<{ templateId: string; versionId: string; sha256: string }> {
	const agreement = await seedAgreement(db, { slug, locales: LOCALES });
	created.templates.push(agreement.templateId);
	return agreement;
}

async function newDocument(slug: string, tier: 'request' | 'nda'): Promise<string> {
	const id = await seedDocument(db, { slug, tier });
	created.documents.push(id);
	return id;
}

async function newGroup(slug: string, position: number, ndaTemplateId?: string): Promise<string> {
	const id = await createGroup(db, { slug, position, ndaTemplateId: ndaTemplateId ?? null }, BY);
	created.groups.push(id);
	return id;
}

/** `setting` is one global table and other files leave rows in it. */
async function clearNdaSettings(): Promise<void> {
	await db
		.delete(setting)
		.where(inArray(setting.key, [defaultTemplateSetting.key, acceptanceScopeSetting.key]));
}

/** RESTRICT: acceptances, versions, then templates; grants, groups, then templates. */
async function cleanUp(): Promise<void> {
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

	await clearNdaSettings();
	for (const ids of Object.values(created)) ids.length = 0;
}

afterAll(async () => {
	await close();
});

beforeEach(async () => {
	await clearNdaSettings();

	({
		templateId: acme,
		versionId: acmeVersionId,
		sha256: acmeSha
	} = await newAgreement(`acme-${randomUUID().slice(0, 8)}`));

	requesterId = await seedRequester(db);
	created.requesters.push(requesterId);
	staffId = await seedStaff(db);
	created.staff.push(staffId);

	documentId = await newDocument(`pack-${randomUUID().slice(0, 8)}`, 'request');
	grantId = await seedGrant(db, { requesterId });
	created.grants.push(grantId);
	await setGrantTiers(db, grantId, ['request']);

	groupId = await newGroup(`acme-${randomUUID().slice(0, 8)}`, 0);
});

afterEach(async () => {
	await cleanUp();
});

async function gateTheDocument(): Promise<void> {
	await setGroupAgreement(db, groupId, acme);
	await setDocumentGroups(db, documentId, [groupId]);
}

describe('live delivery', () => {
	it('stops delivering a document that gains an agreement after approval', async () => {
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);

		await gateTheDocument();

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
	});

	it('keeps delivering when the grant records a waiver for that agreement', async () => {
		await gateTheDocument();
		await recordRequirements(
			db,
			grantId,
			[{ templateId: acme, disposition: 'waived', reason: 'paper' }],
			staffId,
			{ locales: LOCALES }
		);

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
	});

	it('keeps delivering when the requester holds a valid acceptance', async () => {
		await gateTheDocument();
		await recordAcceptance(db, {
			requesterId,
			versionId: acmeVersionId,
			typedName: 'A',
			sha256: acmeSha,
			ip: null,
			ua: null,
			locales: LOCALES
		});

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
	});

	it('stays gated when only one of the document’s groups carries an agreement', async () => {
		// `groupTemplateIds` is `[acme, null]`: the null must not make it read as ungated.
		await gateTheDocument();

		const plain = await newGroup(`plain-${randomUUID().slice(0, 8)}`, 1);
		await setDocumentGroups(db, documentId, [groupId, plain]);

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
	});

	it('requires every agreement the document’s groups carry, whichever row came first', async () => {
		// Both single waivers: Postgres may return either membership first.
		const bosch = await newAgreement(`bosch-${randomUUID().slice(0, 8)}`);
		const boschGroup = await newGroup(`bosch-${randomUUID().slice(0, 8)}`, 1, bosch.templateId);

		await gateTheDocument();
		await setDocumentGroups(db, documentId, [groupId, boschGroup]);

		const waive = async (...templateIds: string[]): Promise<void> => {
			const choices = templateIds.map((templateId) => ({
				templateId,
				disposition: 'waived' as const,
				reason: 'paper'
			}));

			await recordRequirements(db, grantId, choices, staffId, { locales: LOCALES });
		};

		await waive(acme);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);

		await waive(bosch.templateId);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);

		await waive(acme, bosch.templateId);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
	});

	it('covers the requirement with the version locale-completeness chose, not the newest one', async () => {
		const withFrench = [...LOCALES, 'fr'];

		await db
			.insert(ndaTemplateBody)
			.values({ versionId: acmeVersionId, locale: 'fr', bodyMd: '# acme-fr', sha256: 'fr' });

		const two = await createVersion(db, acme);
		await setVersionBody(db, two.versionId, 'de', '# Zwei');
		await setVersionBody(db, two.versionId, 'en', '# Two');
		await publishVersion(db, two.versionId, LOCALES);

		await gateTheDocument();

		await recordAcceptance(db, {
			requesterId,
			versionId: acmeVersionId,
			typedName: 'A',
			sha256: acmeSha,
			ip: null,
			ua: null,
			locales: withFrench
		});

		expect(await mayDownload(db, requesterId, documentId, { locales: withFrench })).toBe(true);

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
	});

	it('stops delivering a document moved to the nda tier', async () => {
		await defaultTemplateSetting.set(db, acme);
		await setGrantTiers(db, grantId, ['request', 'nda']);
		await db.update(document).set({ tier: 'nda' }).where(eq(document.id, documentId));

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
	});

	it('refuses an nda-tier document when no default agreement is configured', async () => {
		await setGrantTiers(db, grantId, ['request', 'nda']);
		await db.update(document).set({ tier: 'nda' }).where(eq(document.id, documentId));

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
	});

	it('never adds a document the grant did not already cover', async () => {
		const unrelated = await newDocument(`unrelated-${randomUUID().slice(0, 8)}`, 'nda');
		const before = (await grantedDocuments(db, requesterId, options)).map((row) => row.documentId);

		await recordRequirements(db, grantId, [], staffId, { locales: LOCALES });
		const after = (await grantedDocuments(db, requesterId, options)).map((row) => row.documentId);

		expect(after.every((id) => before.includes(id))).toBe(true);
		expect(after).not.toContain(unrelated);
	});
});
