import { expect, test } from './fixtures';
import { and, desc, eq, gte } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent } from '../../src/lib/server/db/schema';

// Regression coverage for the two behaviours this product most exists to
// guarantee — instant server-side revocation and an audit trail — needs to
// read the real audit_event table, hence a direct DB connection here rather
// than only asserting on browser-visible state. `DATABASE_URL` is loaded via
// `test:e2e`'s `--env-file-if-exists=.env` (see package.json), pointing at
// the same dev Postgres compose.dev.yaml starts.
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

// The dev-IdP's built-in `devInteractions` login screen (node-oidc-provider)
// renders unlabelled inputs — no <label> or aria-label, only placeholder
// text — so `getByLabel` cannot find them. Selectors below were captured by
// inspecting the rendered form at http://localhost:5556/interaction/<uid>
// (also reproducible with `pnpm exec playwright codegen
// http://localhost:5556`): a `login` field with placeholder "Enter any
// login", a `password` field with placeholder "and password", and a
// "Sign-in" submit button. A second "Authorize" screen follows with a lone
// "Continue" button.
async function signIn(page: import('@playwright/test').Page, account: string) {
	await page.goto('/auth/sso/login');

	// Started before the form is even filled in — Playwright's `response`
	// listener is attached to the page immediately and survives the
	// subsequent same-page navigations, so it reliably observes whichever
	// later action actually triggers the callback request instead of racing
	// it. Returned so callers can assert on the callback's status.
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

/** Where `/de/admin` sends this browser's cookies, without following it. */
async function adminAnswer(page: import('@playwright/test').Page): Promise<string | undefined> {
	const response = await page.request.get('/de/admin', { maxRedirects: 0 });
	return response.status() === 303 ? response.headers()['location'] : `status ${response.status()}`;
}

// The public footer no longer links the console (spec §6.1), so `/admin` itself
// is how staff get in: anonymous, it starts the login instead of dropping them
// on the portal.
test('sends an anonymous visitor to the admin area on to the login', async ({ page, request }) => {
	const response = await request.get('/en/admin', { maxRedirects: 0 });
	expect(response.status()).toBe(303);
	// With the page asked for as the return path (operations spec §Identity and
	// OAuth: an agent's consent page survives the sign-in).
	expect(response.headers()['location']).toBe('/auth/sso/login?returnTo=%2Fen%2Fadmin');

	await page.goto('/en/admin/documents');
	await expect(page.getByPlaceholder('Enter any login')).toBeVisible();
});

test('an admin can sign in and reach the admin area', async ({ page }) => {
	await signIn(page, 'admin');

	// `/admin` or the page it forwards to: phase 2 forwards it to
	// `/admin/insights` until the Overview lands (spec §8), and this stays
	// true when phase 3 restores `/admin` as a real screen.
	await expect(page).toHaveURL(/\/admin$/);
	await expect(page.getByTestId('staff-email')).toHaveText('admin@example.test');
	await expect(page.getByTestId('staff-role')).toHaveText('Admin');
});

test('a user in no mapped group is refused', async ({ page }) => {
	const response = await signIn(page, 'nobody');

	// To a page rather than an error from the callback itself: SvelteKit
	// renders an endpoint's error as the bare static page, with no way back.
	expect(response.status()).toBe(303);
	const location = response.headers()['location'] ?? '';
	expect(location).toMatch(/^\/[a-z]{2}\/auth\/sso\/failed\?reason=no_role$/);
	expect((await page.request.get(location)).status()).toBe(403);
	await expect(page.getByTestId('root-error')).toBeVisible();
	// Another attempt would fail the same way until an administrator acts, so
	// the page says who can help instead of offering one.
	await expect(page.getByTestId('root-error-ask-admin')).toBeVisible();
	await expect(page.getByTestId('root-error-sign-in')).toHaveCount(0);

	// The dev-IdP itself sets its own `_interaction`/`_session.legacy`
	// cookies on the shared `localhost` domain (cookies aren't port-scoped),
	// so asserting zero cookies in the context would fail for reasons
	// unrelated to our guard. What must not exist is *our* session cookie —
	// its absence proves no session was created before the role check ran.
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

	// The server's own answer, not where the browser ends up: an anonymous
	// `/admin` now starts the login, and the IdP, still holding its own session,
	// would sign the browser straight back in and land it on `/admin` again.
	expect(await adminAnswer(page)).toBe('/auth/sso/login?returnTo=%2Fde%2Fadmin');

	// Re-add the cookie the browser just cleared and request /admin again.
	// This proves the session was revoked SERVER-SIDE: if `revokeStaffSession`
	// were ever deleted, the cookie alone would still get the visitor into
	// /admin, since the browser-cleared cookie no longer matters once we
	// hand the old value back ourselves.
	await context.addCookies([sessionCookie]);
	expect(await adminAnswer(page)).toBe('/auth/sso/login?returnTo=%2Fde%2Fadmin');
});

test('records a succeeded login, a logout, and a denied login in the audit trail', async ({
	page,
	browser
}) => {
	// A small grace period rather than `new Date()` exactly at test start,
	// in case the test runner's and the database container's clocks skew.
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

	// The denied login resolves to no staff_user row, so it is recorded under
	// the staff-unresolved actor type — asserting on it separately proves the
	// two actor spaces stay distinct.
	const denied = await db
		.select({ action: auditEvent.action })
		.from(auditEvent)
		.where(and(gte(auditEvent.at, from), eq(auditEvent.actorType, 'staff-unresolved')));

	expect(denied.map((row) => row.action)).toContain('staff.login.denied');
});
