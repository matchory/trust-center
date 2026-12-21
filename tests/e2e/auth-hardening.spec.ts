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
 * A staff identity outside the `admin<parallelIndex>` range every other spec
 * draws from, because this one disables it and a disabled account no other
 * test can stumble into is the whole point. The dev IdP synthesizes any
 * `admin<n>`; see tools/dev-idp/server.js.
 */
const DISABLED_ACCOUNT = 'admin999';

async function setDisabled(disabledAt: Date | null) {
	await db.update(staffUser).set({ disabledAt }).where(eq(staffUser.oidcSub, DISABLED_ACCOUNT));
}

test('a staff member disabled mid-session is refused at the route', async ({ page, context }) => {
	// Defensively, so a retry after a failed run does not start out locked out.
	await setDisabled(null);
	await signInAs(page, DISABLED_ACCOUNT);

	try {
		await setDisabled(new Date());

		// No sign-out, no expiry: the session is still live and the cookie still
		// in the jar. Only the route may refuse it.
		// The server's own answer: following it would reach the IdP, which still
		// holds a session and would start a fresh sign-in.
		const refused = await page.request.get('/de/admin', { maxRedirects: 0 });
		expect(refused.headers()['location']).toBe('/auth/sso/login?returnTo=%2Fde%2Fadmin');

		// And the cookie is gone — a `__Host-` cookie is only cleared by a
		// deletion whose attributes match the set exactly, so this fails if
		// STAFF_COOKIE_OPTIONS ever stops being shared between the two.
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

		// A second sign-in as the same staff member, from another machine.
		await signInAs(await second.newPage(), DISABLED_ACCOUNT);

		// Asked without following: the IdP still holds the first browser's own
		// session and would sign it straight back in.
		const refused = await firstPage.request.get('/de/admin', { maxRedirects: 0 });
		expect(refused.headers()['location']).toBe('/auth/sso/login?returnTo=%2Fde%2Fadmin');
	} finally {
		await first.close();
		await second.close();
	}
});

// Straight to the callback, so no flow cookie was ever set — the shape a
// replayed or forged callback link arrives in, and also that of a sign-in whose
// cookies lapsed at the IdP. Recorded, within the allowances of what anyone can
// send.
test('a callback with no flow cookie is refused and recorded', async ({ page }) => {
	const ua = `no-flow-${crypto.randomUUID()}`;
	await page.setExtraHTTPHeaders({ 'user-agent': ua });

	const response = await page.goto('/auth/sso/callback?code=forged&state=forged');
	// Followed to the sign-in failure page, which answers with the refusal's
	// status inside the portal's chrome rather than the bare static page.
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

// Each start mints the flow cookies a callback needs to reach the IdP's token
// endpoint, so one address may start only so many; past them it is told so,
// and is not sent to the IdP.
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

// An address gets a few recorded failures an hour; past them the callback still
// answers every request, and writes nothing more to a log that is never pruned.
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

// A second sign-in started before the first came back — a double click, another
// tab — overwrites the state cookie, and the first one's callback arrives with a
// state that no longer matches. That is an expired attempt, refused before any
// exchange: it used to reach openid-client and end as an opaque 500.
test('a callback whose state does not match the cookie is refused as expired', async ({
	page,
	context,
	baseURL
}) => {
	// Its own user agent, so the events read back are this test's: the one
	// above records a `state_mismatch` too, and may run beside it.
	const ua = `state-mismatch-${crypto.randomUUID()}`;
	await page.setExtraHTTPHeaders({ 'user-agent': ua });
	// As the login sets them, so the refusal is the mismatch, not a missing cookie.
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
	expect(response?.status()).toBe(400);
	await expect(page).toHaveURL(/\/auth\/sso\/failed\?reason=expired$/);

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

// Login CSRF: a cookie without `__Host-` can be planted by a sibling host.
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

test('a callback carrying only flow cookies another host could plant is refused as expired', async ({
	page,
	context,
	baseURL
}) => {
	const ua = `planted-flow-${crypto.randomUUID()}`;
	await page.setExtraHTTPHeaders({ 'user-agent': ua });
	const url = new URL('/auth', baseURL);
	// What a sibling host could plant: the unprefixed names, with the attacker's state.
	await context.addCookies([
		{ name: 'tc_oidc_state', value: 'planted-state', domain: url.hostname, path: '/auth' },
		{ name: 'tc_oidc_verifier', value: 'planted-verifier', domain: url.hostname, path: '/auth' }
	]);

	const response = await page.goto('/auth/sso/callback?code=attacker-code&state=planted-state');
	expect(response?.status()).toBe(400);

	const failures = await db
		.select({ meta: auditEvent.meta })
		.from(auditEvent)
		.where(and(eq(auditEvent.ua, ua), eq(auditEvent.action, 'staff.login_failed')));
	// The server reads only its `__Host-` names, so the planted state is never
	// compared, let alone exchanged.
	const reasons = failures.map((row) => (row.meta as { reason?: string } | null)?.reason);
	expect(reasons).toEqual(['state_mismatch']);
	await expect(page).toHaveURL(/\/auth\/sso\/failed\?reason=expired$/);
	expect((await context.cookies()).map((cookie) => cookie.name)).not.toContain(
		'__Host-tc_staff_session'
	);
});
