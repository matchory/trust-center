import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { tokenDigest } from '../../src/lib/server/api/token-format';
import { createDb, type Db } from '../../src/lib/server/db';
import { apiToken, auditEvent } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';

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

// A minted API token is shown once and stored as a digest; no later surface carries its secret.
test('a minted token is shown once and is never readable again', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/tokens/new');
	const name = `secret-once-${randomUUID().slice(0, 8)}`;
	await page.getByTestId('token-name').fill(name);
	await page.getByTestId('token-capability-activity:read').check();
	await submitAndWait(page, 'token-create', '/admin/tokens');

	const token = (await page.getByTestId('token-value').innerText()).trim();
	const [, lookup, secret] = /^tc_([A-Z2-7]{8})_([A-Z2-7]{52})$/.exec(token) ?? [];
	expect(secret).toBeDefined();

	// Dismissing the reveal navigates to the clean list, which shows the public half.
	await gotoAdmin(page, '/de/admin/tokens');
	await expect(page.getByText(name)).toBeVisible();
	const surfaces: Record<string, string> = { list: await page.content() };
	expect(surfaces.list).toContain(lookup);

	for (const path of [
		'/de/admin/tokens/__data.json',
		'/de/admin/tokens/new',
		'/de/admin/tokens/new/__data.json',
		'/de/admin/audit',
		'/de/admin/audit/export'
	]) {
		const response = await page.request.get(path);
		expect(response.status(), path).toBe(200);
		surfaces[path] = await response.text();
	}
	expect(surfaces['/de/admin/tokens/__data.json']).toContain(name);
	expect(surfaces['/de/admin/audit/export']).toContain('api_token.created');

	// Stored as its digest, and the event names the token by its row.
	const [row] = await db.select().from(apiToken).where(eq(apiToken.name, name));
	expect(row).toBeDefined();
	expect(row!.tokenHash).toBe(tokenDigest(token));
	surfaces.row = JSON.stringify(row);
	const events = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, row!.id));
	expect(events.map((event) => event.action)).toContain('api_token.created');
	// `seq` is a bigint, which JSON cannot carry; the text is what is searched.
	surfaces.events = JSON.stringify(events, (_, value) =>
		typeof value === 'bigint' ? String(value) : value
	);

	for (const [where, text] of Object.entries(surfaces)) {
		expect(text, where).not.toContain(secret);
	}
});
