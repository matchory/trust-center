import { expect, test } from './fixtures';
import { createApiClientViaAdmin, gotoAdmin, signInAsAdmin } from '../helpers/admin';

test('refuses a request with no credential', async ({ request }) => {
	const response = await request.get('/api/v2/activity');
	expect(response.status()).toBe(401);
});

test('refuses a credential that is not a token', async ({ request }) => {
	const response = await request.get('/api/v2/activity', {
		headers: { authorization: 'Bearer tcb_' + 'A'.repeat(43) }
	});
	expect(response.status()).toBe(401);
});

test('serves activity to a token, sets no cookie and is never cached', async ({
	page,
	request
}) => {
	await signInAsAdmin(page);
	const { token } = await createApiClientViaAdmin(page, ['activity:read']);

	const response = await request.get('/api/v2/activity?limit=5', {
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
	const { token } = await createApiClientViaAdmin(page, ['activity:read']);

	const response = await request.get('/api/v2/activity?cursor=42', {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(response.status()).toBe(422);
});

test('refuses a well-formed cursor the server never issued', async ({ page, request }) => {
	await signInAsAdmin(page);
	const { token } = await createApiClientViaAdmin(page, ['activity:read']);
	const authorization = { authorization: `Bearer ${token}` };

	const first = await request.get('/api/v2/activity?limit=1', { headers: authorization });
	expect(first.status()).toBe(200);
	const issued = (await first.json()).cursor as string;
	expect(typeof issued).toBe('string');
	expect(
		(await request.get(`/api/v2/activity?cursor=${issued}`, { headers: authorization })).status()
	).toBe(200);

	// Forged: the issued position moved past every event, and the legacy `1:0`.
	const parts = Buffer.from(issued, 'base64url').toString('utf8').split(':');
	const seq = BigInt(parts.at(-1)!) + (1n << 40n);
	const forged = [
		Buffer.from([...parts.slice(0, -1), String(seq)].join(':')).toString('base64url'),
		Buffer.from('1:0').toString('base64url')
	];
	for (const cursor of forged) {
		const response = await request.get(`/api/v2/activity?cursor=${cursor}`, {
			headers: authorization
		});
		expect.soft({ cursor, status: response.status() }).toEqual({ cursor, status: 422 });
	}
});

test('a token whose expiry is today still authenticates today', async ({ page, request }) => {
	await signInAsAdmin(page);

	// `<input type="date">` submits `YYYY-MM-DD`, and a credential must not be
	// past its expiry. Read as midnight UTC, an expiry of today mints a
	// credential the page displays once and that never authenticates at all —
	// the failure this test exists for. The UTC date, because the instant the
	// form stores is the UTC end of the day the admin named.
	const today = new Date().toISOString().slice(0, 10);
	const { token } = await createApiClientViaAdmin(page, ['activity:read'], {
		expiresAt: today
	});

	const response = await request.get('/api/v2/activity?limit=1', {
		headers: { authorization: `Bearer ${token}` }
	});

	expect(response.status()).toBe(200);
});

test('refuses a client without the scope', async ({ page, request }) => {
	await signInAsAdmin(page);
	const { token } = await createApiClientViaAdmin(page, ['facts:write']);

	const response = await request.get('/api/v2/activity', {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(response.status()).toBe(403);
});

/** The budget is spent until refused, not counted, since the window may roll over mid-loop. */
test('a rate-limited call names its wait in Retry-After', async ({ page, request }) => {
	await signInAsAdmin(page);
	const { token } = await createApiClientViaAdmin(page, ['activity:read']);
	const headers = { authorization: `Bearer ${token}` };

	let limited = false;
	for (let call = 0; call < 500 && !limited; call++) {
		limited = (await request.get('/api/v2/activity', { headers })).status() === 429;
	}
	expect(limited).toBe(true);

	const plain = await request.get('/api/v2/activity', { headers });
	expect(plain.status()).toBe(429);
	expect(Number(plain.headers()['retry-after'])).toBeGreaterThan(0);
});

test('an admin revokes a secret and the API stops accepting it', async ({ page, request }) => {
	await signInAsAdmin(page);
	const { token, path } = await createApiClientViaAdmin(page, ['activity:read']);

	const authorization = { authorization: `Bearer ${token}` };
	expect((await request.get('/api/v2/activity', { headers: authorization })).status()).toBe(200);

	await gotoAdmin(page, path);
	// Revoking confirms first: the summary opens it, the button inside revokes.
	await page.locator('summary[data-testid^="credential-revoke-"]').click();
	await page.locator('[data-testid^="credential-revoke-"][data-testid$="-confirm"]').click();
	await expect(page.locator('[data-testid^="credential-state-"]')).toHaveText('Widerrufen');

	// Revocation is what the API reads, not a cached decision.
	expect((await request.get('/api/v2/activity', { headers: authorization })).status()).toBe(401);
});

test('the old API answers nothing', async ({ request }) => {
	for (const path of ['/api/v1/activity', '/api/v1/facts', '/api/v1/scim/Users']) {
		expect((await request.get(path)).status(), path).toBe(404);
	}
});
