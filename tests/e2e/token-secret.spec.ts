import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { tokenDigest } from '../../src/lib/server/api/token-format';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	servicePrincipal,
	servicePrincipalCredential
} from '../../src/lib/server/db/schema';
import { createApiClientViaAdmin, gotoAdmin, signInAsAdmin } from '../helpers/admin';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	await closeDb();
});

// A static secret is shown once and stored as a digest; no later surface carries it.
test('a static secret is shown once and is never readable again', async ({ page }) => {
	await signInAsAdmin(page);
	const { token, name, path } = await createApiClientViaAdmin(page, ['activity:read']);

	// Dismissing the reveal navigates to the clean page.
	await page.getByTestId('credential-secret-done').click();
	await expect(page.getByTestId('credential-secret-value')).toHaveCount(0);
	await expect(page.getByTestId('api-client-id')).toBeVisible();
	// Loaded afresh: the document that revealed the secret still carries it in its
	// hydration data until it is replaced.
	await gotoAdmin(page, path);
	const surfaces: Record<string, string> = { page: await page.content() };

	for (const url of [
		path,
		`${path}/__data.json`,
		'/de/admin/api-clients',
		'/de/admin/api-clients/__data.json',
		'/de/admin/audit',
		'/de/admin/audit/export'
	]) {
		const response = await page.request.get(url);
		expect(response.status(), url).toBe(200);
		surfaces[url] = await response.text();
	}
	expect(surfaces['/de/admin/api-clients/__data.json']).toContain(name);
	expect(surfaces['/de/admin/audit/export']).toContain('service_principal.credential_added');

	const [client] = await db.select().from(servicePrincipal).where(eq(servicePrincipal.name, name));
	const [row] = await db
		.select()
		.from(servicePrincipalCredential)
		.where(eq(servicePrincipalCredential.principalId, client!.id));
	expect(row!.secretHash).toBe(tokenDigest(token));
	surfaces.row = JSON.stringify(row);
	const events = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, client!.id));
	expect(events.map((event) => event.action)).toContain('service_principal.credential_added');
	// `seq` is a bigint, which JSON cannot carry; the text is what is searched.
	surfaces.events = JSON.stringify(events, (_, value) =>
		typeof value === 'bigint' ? String(value) : value
	);

	for (const [where, text] of Object.entries(surfaces)) {
		expect(text, where).not.toContain(token);
	}
});
