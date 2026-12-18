import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from './fixtures';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';
import type { ApiCapability } from '../../src/lib/api-types';

/**
 * The only way a token comes into existence. Deliberately drives the real admin
 * form rather than inserting a row: a token minted by a fixture would not prove
 * the surface that mints it works.
 *
 * Takes a `page` and not an `APIRequestContext`: the staff session is an OIDC
 * browser flow and there is no `storageState` in playwright.config.ts, so a
 * bare request context has no session and the admin POST would only ever be
 * redirected away.
 */
async function mintTokenViaAdmin(
	page: Page,
	capabilities: ApiCapability[],
	expiresAt?: string
): Promise<{ token: string; name: string }> {
	await gotoAdmin(page, '/de/admin/tokens/new');

	const name = `e2e-${randomUUID().slice(0, 8)}`;
	await page.getByTestId('token-name').fill(name);
	for (const capability of capabilities) {
		await page.getByTestId(`token-capability-${capability}`).check();
	}
	if (expiresAt) await page.getByTestId('token-expires').fill(expiresAt);
	// `/admin/tokens`, not `/admin/tokens/new`: this form posts to the *list*
	// route's `mint` (spec §9.7), so the response that carries the secret comes
	// back from `/de/admin/tokens?/mint`. Every id above and below is unchanged —
	// §10 freezes those, and the point of A8's move is that the secret changes
	// pages without the form changing shape. This argument is a response-URL
	// predicate, and the URL is the one thing the move was always going to alter.
	await submitAndWait(page, 'token-create', '/admin/tokens');

	const token = (await page.getByTestId('token-value').innerText()).trim();
	expect(token).toMatch(/^tc_[A-Z2-7]{8}_[A-Z2-7]{52}$/);

	return { token, name };
}

test('refuses a request with no credential', async ({ request }) => {
	const response = await request.get('/api/v1/activity');
	expect(response.status()).toBe(401);
});

test('refuses a credential that is not a token', async ({ request }) => {
	const response = await request.get('/api/v1/activity', {
		headers: { authorization: 'Bearer tc_AAAAAAAA_' + 'A'.repeat(52) }
	});
	expect(response.status()).toBe(401);
});

test('serves activity to a token, sets no cookie and is never cached', async ({
	page,
	request
}) => {
	await signInAsAdmin(page);
	const { token } = await mintTokenViaAdmin(page, ['activity:read']);

	const response = await request.get('/api/v1/activity?limit=5', {
		headers: { authorization: `Bearer ${token}` }
	});

	expect(response.status()).toBe(200);
	expect(response.headers()['cache-control']).toBe('no-store');
	// The permanent invariant: no route outside /access sets a cookie.
	expect(response.headers()['set-cookie']).toBeUndefined();

	const body = await response.json();
	expect(Array.isArray(body.events)).toBe(true);
	// The mint itself was audited, so the log is never empty here.
	expect(body.events.length).toBeGreaterThan(0);
	for (const event of body.events) {
		expect(event).not.toHaveProperty('ip');
		expect(event).not.toHaveProperty('ua');
		expect(event).not.toHaveProperty('actorId');
	}
});

test('refuses a cursor the caller made up', async ({ page, request }) => {
	await signInAsAdmin(page);
	const { token } = await mintTokenViaAdmin(page, ['activity:read']);

	const response = await request.get('/api/v1/activity?cursor=42', {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(response.status()).toBe(400);
});

test('refuses a well-formed cursor the server never issued', async ({ page, request }) => {
	await signInAsAdmin(page);
	const { token } = await mintTokenViaAdmin(page, ['activity:read']);
	const authorization = { authorization: `Bearer ${token}` };

	const first = await request.get('/api/v1/activity?limit=1', { headers: authorization });
	expect(first.status()).toBe(200);
	const issued = (await first.json()).cursor as string;
	expect(typeof issued).toBe('string');
	expect(
		(await request.get(`/api/v1/activity?cursor=${issued}`, { headers: authorization })).status()
	).toBe(200);

	// Forged: the issued position moved past every event, and the legacy `1:0`.
	const parts = Buffer.from(issued, 'base64url').toString('utf8').split(':');
	const seq = BigInt(parts.at(-1)!) + (1n << 40n);
	const forged = [
		Buffer.from([...parts.slice(0, -1), String(seq)].join(':')).toString('base64url'),
		Buffer.from('1:0').toString('base64url')
	];
	for (const cursor of forged) {
		const response = await request.get(`/api/v1/activity?cursor=${cursor}`, {
			headers: authorization
		});
		expect.soft({ cursor, status: response.status() }).toEqual({ cursor, status: 400 });
	}
});

test('a token whose expiry is today still authenticates today', async ({ page, request }) => {
	await signInAsAdmin(page);

	// `<input type="date">` submits `YYYY-MM-DD`, and `resolveToken` requires
	// `expires_at > now()`. Read as midnight UTC, an expiry of today mints a
	// credential the page displays once and that never authenticates at all —
	// the failure this test exists for. The UTC date, because the instant the
	// form stores is the UTC end of the day the admin named.
	const today = new Date().toISOString().slice(0, 10);
	const { token } = await mintTokenViaAdmin(page, ['activity:read'], today);

	const response = await request.get('/api/v1/activity?limit=1', {
		headers: { authorization: `Bearer ${token}` }
	});

	expect(response.status()).toBe(200);
});

test('refuses a token without the capability', async ({ page, request }) => {
	await signInAsAdmin(page);
	const { token } = await mintTokenViaAdmin(page, ['facts:write']);

	const response = await request.get('/api/v1/activity', {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(response.status()).toBe(403);
});

/**
 * Issue #80. A client that backs off reads `Retry-After`, not the body; an IdP
 * SCIM client that cannot find it retries on its own schedule and can get its
 * provisioning job quarantined. Over HTTP because the header reaches the
 * response through the framework's `setHeaders`, which no stand-in `resolve`
 * applies.
 *
 * The token holds `scim:write` alone, so it spends its budget on `/activity`
 * 403s: the limit is charged before the capability check, and a refused call
 * does no other work. Spent until refused rather than exactly the budget's
 * worth of calls, because the window is a fixed minute and may roll over
 * mid-loop.
 */
test('a rate-limited call names its wait in Retry-After, SCIM included', async ({
	page,
	request
}) => {
	await signInAsAdmin(page);
	const { token } = await mintTokenViaAdmin(page, ['scim:write']);
	const headers = { authorization: `Bearer ${token}` };

	let limited = false;
	for (let call = 0; call < 500 && !limited; call++) {
		limited = (await request.get('/api/v1/activity', { headers })).status() === 429;
	}
	expect(limited).toBe(true);

	const plain = await request.get('/api/v1/activity', { headers });
	expect(plain.status()).toBe(429);
	const plainWait = /retry after (\d+)s/.exec((await plain.json()).message)?.[1];
	expect(plainWait).toBeDefined();
	expect(plain.headers()['retry-after']).toBe(plainWait);

	const scim = await request.get('/api/v1/scim/Users', { headers });
	expect(scim.status()).toBe(429);
	const scimWait = /retry after (\d+)s/.exec((await scim.json()).detail)?.[1];
	expect(scimWait).toBeDefined();
	expect(scim.headers()['retry-after']).toBe(scimWait);
});

test('an admin revokes a token and the API stops accepting it', async ({ page, request }) => {
	await signInAsAdmin(page);
	const { token, name } = await mintTokenViaAdmin(page, ['activity:read']);

	const authorization = { authorization: `Bearer ${token}` };
	expect((await request.get('/api/v1/activity', { headers: authorization })).status()).toBe(200);

	await gotoAdmin(page, '/de/admin/tokens');
	// Filtered by this token's own name rather than `.first()`: the list is
	// shared with every other e2e worker, including facts.spec.ts's own token
	// mints, and `.first()` (most recently created) is not necessarily this
	// test's token once another file's mint lands in the same window.
	await page.getByTestId('token-search').fill(name);
	// The filter is client-side and reactive, not a navigation `submitAndWait`
	// can wait on — synchronise on its effect (exactly one row left) before
	// clicking, or the click can land while the unfiltered list (and this
	// token's row among others) is still what is on screen.
	const revokeButtons = page.locator('[data-testid^="token-revoke-"]');
	await expect(revokeButtons).toHaveCount(1);
	const row = revokeButtons.first();
	await row.click();
	await expect(page.locator('[data-testid^="token-state-"]').first()).toHaveText('Widerrufen');

	// Revocation is what the API reads, not a cached decision in the guard.
	expect((await request.get('/api/v1/activity', { headers: authorization })).status()).toBe(401);
});

test('a mint with no capability comes back to the form, not to the list', async ({ page }) => {
	// The mint action lives on the *list* route (spec §9.7) and the form is
	// deliberately unenhanced, so a `fail()` would render the token table while
	// telling the operator a field is required — with no field on screen. It
	// redirects to the form instead, naming the field in the query.
	//
	// `capabilities` and not `name`: the name input is natively `required`, so
	// the browser refuses that one before a request is made. Checking no
	// capability is the refusal a server actually has to make.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/tokens/new');

	await page.getByTestId('token-name').fill(`e2e-${randomUUID().slice(0, 8)}`);
	await page.getByTestId('token-create').click();

	// Asserts that the refusal *arrives*, on the page that can act on it.
	await expect(page.getByTestId('error-token')).toBeVisible();
	await expect(page).toHaveURL(/\/admin\/tokens\/new\?error=capabilities$/);
});
