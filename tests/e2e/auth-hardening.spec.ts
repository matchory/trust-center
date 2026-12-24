import { expect, test } from './fixtures';
import { and, eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent, staffUser } from '../../src/lib/server/db/schema';
import { signInAs } from '../helpers/admin';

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

/**
 * Outside the `admin<parallelIndex>` range other specs sign in with, since this one gets disabled.
 */
const DISABLED_ACCOUNT = 'admin999';

async function setDisabled(disabledAt: Date | null) {
	await db.update(staffUser).set({ disabledAt }).where(eq(staffUser.oidcSub, DISABLED_ACCOUNT));
}

test('a staff member disabled mid-session is refused at the route', async ({ page, context }) => {
	await setDisabled(null);
	await signInAs(page, DISABLED_ACCOUNT);

	try {
		await setDisabled(new Date());

		// Not followed: the IdP still holds a session and would sign in afresh.
		const refused = await page.request.get('/de/admin', { maxRedirects: 0 });
		expect(refused.headers()['location']).toBe('/auth/sso/login?returnTo=%2Fde%2Fadmin');

		// A `__Host-` cookie is cleared only by a deletion whose attributes match the set exactly.
		const cookieNames = (await context.cookies()).map((cookie) => cookie.name);
		expect(cookieNames).not.toContain('__Host-tc_staff_session');
	} finally {
		await setDisabled(null);
	}
});

test('signing in again revokes the session held elsewhere', async ({ browser }) => {
	const first = await browser.newContext();
	const second = await browser.newContext();

	try {
		const firstPage = await first.newPage();
		await signInAs(firstPage, DISABLED_ACCOUNT);

		await signInAs(await second.newPage(), DISABLED_ACCOUNT);

		const refused = await firstPage.request.get('/de/admin', { maxRedirects: 0 });
		expect(refused.headers()['location']).toBe('/auth/sso/login?returnTo=%2Fde%2Fadmin');
	} finally {
		await first.close();
		await second.close();
	}
});

test('a callback with no flow cookie is refused and recorded', async ({ page }) => {
	const ua = `no-flow-${crypto.randomUUID()}`;
	await page.setExtraHTTPHeaders({ 'user-agent': ua });

	const response = await page.goto('/auth/sso/callback?code=forged&state=forged.restarted');
	expect(response?.status()).toBe(400);
	await expect(page).toHaveURL(/\/auth\/sso\/failed\?reason=expired$/);
	await expect(page.getByTestId('root-error-sign-in')).toBeVisible();

	const failures = await db
		.select({ meta: auditEvent.meta })
		.from(auditEvent)
		.where(and(eq(auditEvent.ua, ua), eq(auditEvent.action, 'staff.login_failed')));
	expect(failures.map((row) => (row.meta as { reason?: string } | null)?.reason)).toEqual([
		'state_mismatch'
	]);
});

test('starting thirty-one sign-ins from one address refuses the last', async ({ request }) => {
	for (let i = 0; i < 30; i++) {
		const started = await request.get('/auth/sso/login', { maxRedirects: 0 });
		expect(started.status()).toBe(303);
		expect(started.headers()['location']).not.toMatch(/\/auth\/sso\/failed/);
	}
	const refused = await request.get('/auth/sso/login', { maxRedirects: 0 });
	expect(refused.status()).toBe(303);
	expect(refused.headers()['location']).toMatch(/\/auth\/sso\/failed\?reason=throttled$/);
	const page = await request.get(refused.headers()['location']!);
	expect(page.status()).toBe(429);
});

test('a flood of IdP errors from one address is answered, and recorded only so often', async ({
	request
}) => {
	const ua = `idp-flood-${crypto.randomUUID()}`;
	for (let i = 0; i < 12; i++) {
		const response = await request.get(
			`/auth/sso/callback?error=access_denied&error_description=${'x'.repeat(2000)}`,
			{ headers: { 'user-agent': ua }, maxRedirects: 0 }
		);
		expect(response.status()).toBe(303);
		expect(response.headers()['location']).toMatch(/\/auth\/sso\/failed\?reason=idp$/);
	}

	const failures = await db
		.select({ meta: auditEvent.meta })
		.from(auditEvent)
		.where(and(eq(auditEvent.ua, ua), eq(auditEvent.action, 'staff.login_failed')));
	expect(failures).toHaveLength(10);
	for (const { meta } of failures) {
		expect((meta as { errorDescription: string }).errorDescription).toHaveLength(256);
	}
});

test('a callback whose state does not match the cookie starts the sign-in over', async ({
	page,
	context,
	baseURL
}) => {
	const ua = `state-mismatch-${crypto.randomUUID()}`;
	await page.setExtraHTTPHeaders({ 'user-agent': ua });
	const url = new URL('/', baseURL);
	await context.addCookies(
		['__Host-tc_oidc_state', '__Host-tc_oidc_verifier'].map((name) => ({
			name,
			value: 'from-the-newer-sign-in',
			domain: url.hostname,
			path: '/',
			secure: true
		}))
	);

	const response = await page.goto('/auth/sso/callback?code=forged&state=from-the-older-one');
	expect(response?.status()).toBe(200);
	await expect(page.getByPlaceholder('Enter any login')).toBeVisible();

	const failures = await db
		.select({ meta: auditEvent.meta })
		.from(auditEvent)
		.where(and(eq(auditEvent.ua, ua), eq(auditEvent.action, 'staff.login_failed')));
	const reasons = failures.map((row) => (row.meta as { reason?: string } | null)?.reason);
	expect(reasons).toContain('state_mismatch');
	expect(reasons).not.toContain('code_exchange_failed');
});

test('an unknown sign-in failure reason is a plain not-found page', async ({ page }) => {
	const response = await page.goto('/en/auth/sso/failed?reason=made-up');
	expect(response?.status()).toBe(404);
	await expect(page.getByTestId('root-error-sign-in')).toHaveCount(0);
});

test('the sign-in flow cookies are host-locked', async ({ request }) => {
	const response = await request.get('/auth/sso/login', { maxRedirects: 0 });
	expect(response.status()).toBe(303);
	const cookies = response
		.headersArray()
		.filter(({ name }) => name.toLowerCase() === 'set-cookie')
		.map(({ value }) => value);
	expect(cookies.length).toBeGreaterThan(0);
	for (const cookie of cookies) {
		const name = cookie.split('=')[0]!;
		expect.soft(name, `${cookie}`).toMatch(/^__Host-/);
		expect.soft(cookie, `${name} path`).toMatch(/;\s*Path=\/(;|$)/i);
		expect.soft(cookie, `${name} secure`).toMatch(/;\s*Secure/i);
	}
});

test('a callback carrying only flow cookies another host could plant signs nobody in', async ({
	page,
	context,
	baseURL
}) => {
	const ua = `planted-flow-${crypto.randomUUID()}`;
	await page.setExtraHTTPHeaders({ 'user-agent': ua });
	const url = new URL('/auth', baseURL);
	await context.addCookies([
		{ name: 'tc_oidc_state', value: 'planted-state', domain: url.hostname, path: '/auth' },
		{ name: 'tc_oidc_verifier', value: 'planted-verifier', domain: url.hostname, path: '/auth' }
	]);

	const response = await page.goto('/auth/sso/callback?code=attacker-code&state=planted-state');
	expect(response?.status()).toBe(200);

	const failures = await db
		.select({ meta: auditEvent.meta })
		.from(auditEvent)
		.where(and(eq(auditEvent.ua, ua), eq(auditEvent.action, 'staff.login_failed')));
	// The server reads only its `__Host-` names, so the planted state is never
	// compared, let alone exchanged.
	const reasons = failures.map((row) => (row.meta as { reason?: string } | null)?.reason);
	expect(reasons).toEqual(['state_mismatch']);
	await expect(page.getByPlaceholder('Enter any login')).toBeVisible();
	expect((await context.cookies()).map((cookie) => cookie.name)).not.toContain(
		'__Host-tc_staff_session'
	);
});

test('a sign-in left at the IdP until it lapsed finishes on the page it was for', async ({
	page,
	context
}) => {
	await setDisabled(null);
	await page.goto('/en/admin/documents');
	await expect(page.getByPlaceholder('Enter any login')).toBeVisible();
	await context.clearCookies({ name: /^__Host-tc_oidc_(state|verifier)$/ });

	await page.getByPlaceholder('Enter any login').fill(DISABLED_ACCOUNT);
	await page.getByPlaceholder('and password').fill('any-password');
	await page.getByRole('button', { name: /sign-?in/i }).click();
	await page.getByRole('button', { name: /continue/i }).click();

	await expect(page).toHaveURL(/\/en\/admin\/documents$/);
});

test('someone signed in is sent past the sign-in pages', async ({ page }) => {
	await setDisabled(null);
	await signInAs(page, DISABLED_ACCOUNT);

	for (const path of [
		'/auth/sso/login',
		'/de/auth/sso/failed?reason=expired',
		'/auth/sso/callback?code=stale&state=stale'
	]) {
		await page.goto(path);
		await expect(page, path).toHaveURL(/\/admin$/);
	}
});
