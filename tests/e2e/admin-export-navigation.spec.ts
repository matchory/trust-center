import { and, eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent } from '../../src/lib/server/db/schema';
import { signInAsAdmin } from '../helpers/admin';
import { expect, test } from './fixtures';

/**
 * The console's three downloads each write an audit event, and the staff
 * cookie is `SameSite=Lax`: a link on another site would otherwise record an
 * export in the person's name. A navigation another site started is sent to
 * the download's page, which writes nothing; one from the console itself is
 * answered.
 */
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

const DOWNLOADS = [
	['/de/admin/requests/export?segment=pending', '/de/admin/requests'],
	['/de/admin/audit/export', '/de/admin/audit'],
	['/de/admin/companies/acme.example/report', '/de/admin/companies/acme.example']
] as const;

for (const [download, page] of DOWNLOADS) {
	test(`${download} sends a cross-site navigation to its page`, async ({ page: browser }) => {
		await signInAsAdmin(browser);

		for (const site of ['cross-site', 'same-site']) {
			const refused = await browser.request.get(download, {
				headers: { 'sec-fetch-site': site, 'sec-fetch-mode': 'navigate' },
				maxRedirects: 0
			});
			expect(refused.status(), site).toBe(303);
			expect(refused.headers()['location'], site).toBe(page);
		}

		// A browser that sends no `Sec-Fetch-Site` is judged by where it came from.
		const referred = await browser.request.get(download, {
			headers: { referer: 'https://elsewhere.example/page' },
			maxRedirects: 0
		});
		expect(referred.status(), 'referer').toBe(303);
		expect(referred.headers()['location'], 'referer').toBe(page);

		const answered = await browser.request.get(download, {
			headers: { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' },
			maxRedirects: 0
		});
		expect(answered.status()).toBe(200);
	});
}

test('a refused export records nothing', async ({ page }) => {
	await signInAsAdmin(page);
	// The request export records the user agent, so this case's events are its own.
	const ua = `foreign-export-${crypto.randomUUID()}`;

	const refused = await page.request.get('/de/admin/requests/export', {
		headers: { 'sec-fetch-site': 'cross-site', 'user-agent': ua },
		maxRedirects: 0
	});
	expect(refused.status()).toBe(303);
	const answered = await page.request.get('/de/admin/requests/export', {
		headers: { 'sec-fetch-site': 'same-origin', 'user-agent': ua },
		maxRedirects: 0
	});
	expect(answered.status()).toBe(200);

	const events = await db
		.select({ id: auditEvent.id })
		.from(auditEvent)
		.where(and(eq(auditEvent.ua, ua), eq(auditEvent.action, 'request_export.generated')));
	expect(events).toHaveLength(1);
});
