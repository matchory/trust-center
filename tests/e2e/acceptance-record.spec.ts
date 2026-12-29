import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { CLIENT_ADDRESS_HEADER, expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	requester
} from '../../src/lib/server/db/schema';
import { newStorageKey } from '../../src/lib/server/storage/local';
import { signInAs } from '../helpers/access';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';
import { blankPdf, drawnText } from '../helpers/pdf';
import { storage } from '../helpers/theme';
import { gateGrantBehind, SeededRows, seedAgreement, seedInertGrant } from '../setup/fixtures';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
let agreement: Awaited<ReturnType<typeof seedAgreement>>;
let slug: string;
const requesterIds: string[] = [];
const storageKeys: string[] = [];
const seeded = new SeededRows();
let owner: { requesterId: string; acceptanceId: string };
let colleague: { requesterId: string; acceptanceId: string };

async function seedSignatory(
	domain: string,
	undrawn?: { acceptedAt: Date; templateSha256?: string }
) {
	const email = `record-${randomUUID()}@${domain}`;
	const [person] = await db
		.insert(requester)
		.values({ email, name: 'Record Holder', company: 'Acme', companyDomain: domain, locale: 'en' })
		.returning({ id: requester.id });
	requesterIds.push(person!.id);

	let recordPdfKey: string | null = null;
	if (!undrawn) {
		recordPdfKey = (await storage().put(newStorageKey(), await blankPdf(1))).key;
		storageKeys.push(recordPdfKey);
	}

	const [acceptance] = await db
		.insert(ndaAcceptance)
		.values({
			requesterId: person!.id,
			versionId: agreement.versionId,
			typedName: 'Record Holder',
			email,
			company: 'Acme',
			companyDomain: domain,
			templateSha256: agreement.sha256,
			recordPdfKey,
			...undrawn
		})
		.returning({ id: ndaAcceptance.id });

	return { email, requesterId: person!.id, acceptanceId: acceptance!.id };
}

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	slug = `record-owner-${randomUUID().slice(0, 8)}`;
	agreement = await seedAgreement(db, { slug, locales: ['en', 'de'] });

	const domain = `record-${randomUUID().slice(0, 8)}.example`;
	owner = await seedSignatory(domain);
	colleague = await seedSignatory(domain);
});

test.afterAll(async () => {
	const records = await db
		.select({ key: ndaAcceptance.recordPdfKey })
		.from(ndaAcceptance)
		.where(eq(ndaAcceptance.versionId, agreement.versionId));
	await seeded.cleanUp(db);
	// Requesters first: a version is RESTRICT while an acceptance still points at it.
	if (requesterIds.length > 0)
		await db.delete(requester).where(inArray(requester.id, requesterIds));
	await db.delete(ndaTemplateVersion).where(eq(ndaTemplateVersion.id, agreement.versionId));
	await db.delete(ndaTemplate).where(eq(ndaTemplate.id, agreement.templateId));
	const drawn = records.flatMap(({ key }) => (key ? [key] : []));
	for (const key of new Set([...storageKeys, ...drawn])) await storage().delete(key);
	await closeDb();
});

test("a requester gets their own acceptance record and nobody else's", async ({
	page,
	context,
	browser,
	clientAddress
}) => {
	await signInAs(db, context, owner.requesterId, 'en');
	const own = await page.request.get(`/en/access/records/${owner.acceptanceId}`);
	expect(own.status()).toBe(200);
	expect(own.headers()['content-type']).toContain('application/pdf');

	const unknown = await page.request.get(`/en/access/records/${randomUUID()}`);
	expect(unknown.status()).toBe(404);
	const notFound = await unknown.text();

	const other = await browser.newContext({
		extraHTTPHeaders: { [CLIENT_ADDRESS_HEADER]: clientAddress }
	});
	try {
		await signInAs(db, other, colleague.requesterId, 'en');
		const theirOwn = await other.request.get(`/en/access/records/${colleague.acceptanceId}`);
		expect(theirOwn.status()).toBe(200);

		const foreign = await other.request.get(`/en/access/records/${owner.acceptanceId}`);
		expect(foreign.status()).toBe(404);
		expect(await foreign.text()).toBe(notFound);
	} finally {
		await other.close();
	}

	const anonymous = await browser.newContext({
		extraHTTPHeaders: { [CLIENT_ADDRESS_HEADER]: clientAddress }
	});
	try {
		const response = await anonymous.request.get(`/en/access/records/${owner.acceptanceId}`);
		expect(response.status()).toBe(404);
	} finally {
		await anonymous.close();
	}
});

test('a record that is not drawn yet is announced, and appears once it is', async ({
	page,
	context
}) => {
	test.setTimeout(150_000);
	const signatory = await seedSignatory(`record-${randomUUID().slice(0, 8)}.example`, {
		acceptedAt: new Date()
	});
	await signInAs(db, context, signatory.requesterId, 'en');

	await page.goto(`/en/access/records/${signatory.acceptanceId}`);

	await expect(page).toHaveURL(/\/en\/access$/);
	await expect(page.getByTestId(`access-record-due-${slug}`)).toHaveText(
		'The record is not ready yet. Once it is, you can download it here.'
	);
	await expect(page.getByTestId(`access-record-download-${slug}`)).toHaveCount(0);

	// Old enough now for the job, which runs every minute.
	await db
		.update(ndaAcceptance)
		.set({ acceptedAt: new Date(Date.now() - 2 * 60_000) })
		.where(eq(ndaAcceptance.id, signatory.acceptanceId));
	await expect(async () => {
		await page.reload();
		await expect(page.getByTestId(`access-record-download-${slug}`)).toBeVisible({ timeout: 500 });
	}).toPass({ timeout: 100_000, intervals: [3_000] });
	await expect(page.getByTestId(`access-record-due-${slug}`)).toHaveCount(0);
	const record = await page.request.get(`/en/access/records/${signatory.acceptanceId}`);
	expect(record.status()).toBe(200);
	expect(await drawnText(await record.body())).toContain('Record Holder');
});

test('staff see an accepted agreement whose record is missing', async ({ page }) => {
	const { templateId } = agreement;
	const signatory = await seedSignatory(`record-${randomUUID().slice(0, 8)}.example`, {
		acceptedAt: new Date(Date.now() - 60 * 60_000),
		// No text has this hash, so the job cannot draw it.
		templateSha256: 'f'.repeat(64)
	});
	const grantId = await seedInertGrant(db, {
		requesterId: signatory.requesterId,
		requires: [templateId]
	});
	seeded.grants.push(grantId);
	const gate = await gateGrantBehind(db, { grantId, templateId });
	seeded.groups.push(gate.groupId);
	seeded.documents.push(gate.documentId);
	seeded.categories.push(gate.categoryId);

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/attention');
	await expect(page.getByTestId(`attention-record-${signatory.acceptanceId}`)).toContainText(
		signatory.email
	);

	await gotoAdmin(page, `/en/admin/grants/${grantId}`);
	await expect(page.getByTestId(`grant-record-due-${slug}`)).toHaveText(
		'The acceptance record has not been created yet.'
	);
});
