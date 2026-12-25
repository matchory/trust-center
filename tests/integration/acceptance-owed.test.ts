import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { agreementOwed } from '../../src/lib/server/access/agreements';
import { createGroup, setDocumentGroups } from '../../src/lib/server/access/groups';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantNda,
	accessGroup,
	accessRequest,
	accessRequestDocument,
	document,
	documentCategory,
	ndaTemplate,
	ndaTemplateVersion,
	requester
} from '../../src/lib/server/db/schema';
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

const LOCALES = ['de', 'en'];
const suffix = randomUUID().slice(0, 8);

let db: Db;
let close: () => Promise<void>;
let templateId: string;
let documentId: string;
let groupId: string;
const requesterIds: string[] = [];

async function person(): Promise<string> {
	const id = await seedRequester(db);
	requesterIds.push(id);
	return id;
}

beforeAll(async () => {
	useTestConfig();
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));

	({ templateId } = await seedAgreement(db, { slug: `owed-${suffix}`, locales: LOCALES }));
	// A group's own agreement: the deployment's default one is changed by other files.
	documentId = await seedDocument(db, { slug: `owed-doc-${suffix}`, tier: 'request' });
	groupId = await createGroup(
		db,
		{
			slug: `owed-${suffix}`,
			position: 0,
			ndaTemplateId: templateId
		},
		BY
	);
	await setDocumentGroups(db, documentId, [groupId]);
});

afterAll(async () => {
	if (requesterIds.length > 0) {
		await db.delete(accessGrant).where(inArray(accessGrant.requesterId, requesterIds));
		await db.delete(accessRequest).where(inArray(accessRequest.requesterId, requesterIds));
		await db.delete(requester).where(inArray(requester.id, requesterIds));
	}
	const [doc] = await db
		.delete(document)
		.where(eq(document.id, documentId))
		.returning({ categoryId: document.categoryId });
	if (doc) await db.delete(documentCategory).where(eq(documentCategory.id, doc.categoryId));
	await db.delete(accessGroup).where(eq(accessGroup.id, groupId));
	await db.delete(ndaTemplateVersion).where(eq(ndaTemplateVersion.templateId, templateId));
	await db.delete(ndaTemplate).where(eq(ndaTemplate.id, templateId));
	await close();
});

it('owes nothing to a requester nothing asks it of', async () => {
	expect(await agreementOwed(db, await person(), templateId, { locales: LOCALES })).toBe(false);
});

it('owes what a live grant’s documents require now, and not once the grant is revoked', async () => {
	const requesterId = await person();
	const grantId = await seedInertGrant(db, { requesterId, requires: [templateId] });
	await db.insert(accessGrantDocument).values({ grantId, documentId });
	expect(await agreementOwed(db, requesterId, templateId, { locales: LOCALES })).toBe(true);

	await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, grantId));
	expect(await agreementOwed(db, requesterId, templateId, { locales: LOCALES })).toBe(false);
});

it('does not owe what a grant recorded but no document it covers asks for any more', async () => {
	const requesterId = await person();
	await seedInertGrant(db, { requesterId, requires: [templateId] });
	expect(await agreementOwed(db, requesterId, templateId, { locales: LOCALES })).toBe(false);
});

it('owes what a document a live grant confers requires now, unless that grant waived it', async () => {
	const requesterId = await person();
	const grantId = await seedGrant(db, { requesterId });
	await db.insert(accessGrantDocument).values({ grantId, documentId });
	expect(await agreementOwed(db, requesterId, templateId, { locales: LOCALES })).toBe(true);

	await db
		.insert(accessGrantNda)
		.values({ grantId, ndaTemplateId: templateId, disposition: 'waived', reason: 'on paper' });
	expect(await agreementOwed(db, requesterId, templateId, { locales: LOCALES })).toBe(false);
});

it('owes what an open request would require, and not once it is decided', async () => {
	const requesterId = await person();
	const requestId = await seedRequest(db, { requesterId });
	await db.insert(accessRequestDocument).values({ requestId, documentId });
	expect(await agreementOwed(db, requesterId, templateId, { locales: LOCALES })).toBe(true);

	await db
		.update(accessRequest)
		.set({ status: 'denied', decidedAt: new Date() })
		.where(eq(accessRequest.id, requestId));
	expect(await agreementOwed(db, requesterId, templateId, { locales: LOCALES })).toBe(false);
});
