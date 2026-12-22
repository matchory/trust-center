import { expect, test } from './fixtures';
import { and, desc, eq, gte } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent } from '../../src/lib/server/db/schema';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error(
		'DATABASE_URL is not set — the e2e suite asserts against the real audit_event ' +
			"table and needs it (see .env.example, and package.json's test:e2e script)."
	);
}
let db: Db;
let closeDb: () => Promise<void>;

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	await closeDb();
});

async function signIn(page: import('@playwright/test').Page, account: string) {
	await page.goto('/auth/sso/login');

	// Listening before the form is filled in, so the callback cannot be missed.
	const callbackResponse = page.waitForResponse((response) =>
		response.url().includes('/auth/sso/callback')
	);

	await page.getByPlaceholder('Enter any login').fill(account);
	await page.getByPlaceholder('and password').fill('any-password');
	await page.getByRole('button', { name: /sign-?in|continue|login/i }).click();

	const consent = page.getByRole('button', { name: /continue|authorize|allow/i });
	if (await consent.isVisible().catch(() => false)) {
		await consent.click();
	}

	return callbackResponse;
}

/** Not followed: the IdP still holds a session and would sign the browser back in. */
async function adminAnswer(page: import('@playwright/test').Page): Promise<string | undefined> {
	const response = await page.request.get('/de/admin', { maxRedirects: 0 });
	return response.status() === 303 ? response.headers()['location'] : `status ${response.status()}`;
}

test('sends an anonymous visitor to the admin area on to the login', async ({ page, request }) => {
	const response = await request.get('/en/admin', { maxRedirects: 0 });
	expect(response.status()).toBe(303);
	expect(response.headers()['location']).toBe('/auth/sso/login?returnTo=%2Fen%2Fadmin');

	await page.goto('/en/admin/documents');
	await expect(page.getByPlaceholder('Enter any login')).toBeVisible();
});

test('an admin can sign in and reach the admin area', async ({ page }) => {
	await signIn(page, 'admin');

	await expect(page).toHaveURL(/\/admin$/);
	await expect(page.getByTestId('staff-email')).toHaveText('admin@example.test');
	await expect(page.getByTestId('staff-role')).toHaveText('Admin');
});

test('a user in no mapped group is refused', async ({ page }) => {
	const response = await signIn(page, 'nobody');

	expect(response.status()).toBe(303);
	const location = response.headers()['location'] ?? '';
	expect(location).toMatch(/^\/[a-z]{2}\/auth\/sso\/failed\?reason=no_role$/);
	expect((await page.request.get(location)).status()).toBe(403);
	await expect(page.getByTestId('root-error')).toBeVisible();
	await expect(page.getByTestId('root-error-ask-admin')).toBeVisible();
	await expect(page.getByTestId('root-error-sign-in')).toHaveCount(0);

	// The dev IdP sets cookies on `localhost` too, since they are not port-scoped, so only ours
	// counts.
	const cookieNames = (await page.context().cookies()).map((cookie) => cookie.name);
	expect(cookieNames).not.toContain('__Host-tc_staff_session');
});

test('signing out revokes the session immediately, at the server', async ({ page, context }) => {
	await signIn(page, 'admin');
	await expect(page).toHaveURL(/\/admin$/);

	const sessionCookie = (await context.cookies()).find(
		(cookie) => cookie.name === '__Host-tc_staff_session'
	);
	if (!sessionCookie) throw new Error('expected a __Host-tc_staff_session cookie after signing in');

	await page.getByTestId('sign-out').click();
	await expect(page).toHaveURL(/\/de$/);

	expect(await adminAnswer(page)).toBe('/auth/sso/login?returnTo=%2Fde%2Fadmin');

	// The browser cleared it; sent again, it shows the session was revoked on the server.
	await context.addCookies([sessionCookie]);
	expect(await adminAnswer(page)).toBe('/auth/sso/login?returnTo=%2Fde%2Fadmin');
});

test('records a succeeded login, a logout, and a denied login in the audit trail', async ({
	page,
	browser
}) => {
	const from = new Date(Date.now() - 5_000);

	await signIn(page, 'admin');
	await expect(page).toHaveURL(/\/admin$/);
	await page.getByTestId('sign-out').click();
	await expect(page).toHaveURL(/\/de$/);

	const deniedContext = await browser.newContext();
	try {
		const deniedPage = await deniedContext.newPage();
		const deniedResponse = await signIn(deniedPage, 'nobody');
		expect(deniedResponse.headers()['location']).toMatch(/reason=no_role$/);
	} finally {
		await deniedContext.close();
	}

	const recent = await db
		.select({ action: auditEvent.action, actorType: auditEvent.actorType })
		.from(auditEvent)
		.where(and(gte(auditEvent.at, from), eq(auditEvent.actorType, 'staff')))
		.orderBy(desc(auditEvent.seq));
	const actions = recent.map((row) => row.action);

	expect(actions).toContain('staff.login.succeeded');
	expect(actions).toContain('staff.logout');

	const denied = await db
		.select({ action: auditEvent.action })
		.from(auditEvent)
		.where(and(gte(auditEvent.at, from), eq(auditEvent.actorType, 'staff-unresolved')));

	expect(denied.map((row) => row.action)).toContain('staff.login.denied');
});
