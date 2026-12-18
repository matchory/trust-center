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
import { blankPdf } from '../helpers/pdf';
import { storage } from '../helpers/theme';
import { seedAgreement } from '../setup/fixtures';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

// The record endpoint runs without the /access layout's guard; its ownership check is the only
// one. Two signatories share a company domain and agreement version.

let db: Db;
let closeDb: () => Promise<void>;
let templateId: string;
const requesterIds: string[] = [];
const storageKeys: string[] = [];
let owner: { requesterId: string; acceptanceId: string };
let colleague: { requesterId: string; acceptanceId: string };

async function seedSignatory(versionId: string, domain: string, sha256: string) {
	const email = `record-${randomUUID()}@${domain}`;
	const [person] = await db
		.insert(requester)
		.values({ email, name: 'Record Holder', company: 'Acme', companyDomain: domain, locale: 'en' })
		.returning({ id: requester.id });
	requesterIds.push(person!.id);

	const stored = await storage().put(newStorageKey(), await blankPdf(1));
	storageKeys.push(stored.key);

	const [acceptance] = await db
		.insert(ndaAcceptance)
		.values({
			requesterId: person!.id,
			versionId,
			typedName: 'Record Holder',
			email,
			company: 'Acme',
			companyDomain: domain,
			templateSha256: sha256,
			recordPdfKey: stored.key
		})
		.returning({ id: ndaAcceptance.id });

	return { requesterId: person!.id, acceptanceId: acceptance!.id };
}

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	const slug = `record-owner-${randomUUID().slice(0, 8)}`;
	const seeded = await seedAgreement(db, { slug, locales: ['en', 'de'] });
	templateId = seeded.templateId;

	const domain = `record-${randomUUID().slice(0, 8)}.example`;
	owner = await seedSignatory(seeded.versionId, domain, seeded.sha256);
	colleague = await seedSignatory(seeded.versionId, domain, seeded.sha256);
});

test.afterAll(async () => {
	// Requesters first: their acceptances cascade, and a version is RESTRICT
	// while an acceptance still points at it.
	if (requesterIds.length > 0)
		await db.delete(requester).where(inArray(requester.id, requesterIds));
	if (templateId) {
		await db.delete(ndaTemplateVersion).where(eq(ndaTemplateVersion.templateId, templateId));
		await db.delete(ndaTemplate).where(eq(ndaTemplate.id, templateId));
	}
	for (const key of storageKeys) await storage().delete(key);
	await closeDb();
});

test("a requester gets their own acceptance record and nobody else's", async ({
	page,
	context,
	browser,
	clientAddress
}) => {
	// The owner is served first, so the refusals below are about who asks.
	await signInAs(db, context, owner.requesterId, 'en');
	const own = await page.request.get(`/en/access/records/${owner.acceptanceId}`);
	expect(own.status()).toBe(200);
	expect(own.headers()['content-type']).toContain('application/pdf');

	const unknown = await page.request.get(`/en/access/records/${randomUUID()}`);
	expect(unknown.status()).toBe(404);
	const notFound = await unknown.text();

	// A colleague at the same company, signed in, holding a record of the same
	// version, asks for the owner's: the same answer as an id that never existed.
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

	// And with no session at all.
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
