import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	requester
} from '../../src/lib/server/db/schema';
import { signInAs } from '../helpers/access';
import { seedAgreement, seedInertGrant, seedRequester } from '../setup/fixtures';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

// The page checks that the requester owes the agreement in its URL; the version
// arrives in the form. A version of another agreement must not be signed on the
// strength of that check.

let db: Db;
let closeDb: () => Promise<void>;
const templateIds: string[] = [];
const requesterIds: string[] = [];

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	// Requesters first: their grants and acceptances cascade, and a version is
	// RESTRICT while either still points at its template.
	if (requesterIds.length > 0)
		await db.delete(requester).where(inArray(requester.id, requesterIds));
	if (templateIds.length > 0) {
		await db.delete(ndaTemplateVersion).where(inArray(ndaTemplateVersion.templateId, templateIds));
		await db.delete(ndaTemplate).where(inArray(ndaTemplate.id, templateIds));
	}
	await closeDb();
});

test('a version of another agreement posted to an owed agreement is refused', async ({
	page,
	context
}) => {
	const owed = await seedAgreement(db, {
		slug: `owed-${randomUUID().slice(0, 8)}`,
		locales: ['en', 'de']
	});
	const other = await seedAgreement(db, {
		slug: `other-${randomUUID().slice(0, 8)}`,
		locales: ['en', 'de']
	});
	templateIds.push(owed.templateId, other.templateId);

	const requesterId = await seedRequester(db, { email: `signer-${randomUUID()}@version.example` });
	requesterIds.push(requesterId);
	await seedInertGrant(db, { requesterId, requires: [owed.templateId] });

	await signInAs(db, context, requesterId, 'en');
	await page.goto(`/en/access/agreements/${owed.templateId}`);

	const response = await page.request.post(`/en/access/agreements/${owed.templateId}`, {
		form: { typedName: 'A Signer', versionId: other.versionId, sha256: other.sha256 },
		headers: { origin: new URL(page.url()).origin }
	});

	expect(response.status()).toBe(403);
	expect(
		await db.select().from(ndaAcceptance).where(eq(ndaAcceptance.requesterId, requesterId))
	).toHaveLength(0);
});
