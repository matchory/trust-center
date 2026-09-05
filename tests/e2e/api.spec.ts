import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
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
async function mintTokenViaAdmin(page: Page, capabilities: ApiCapability[]): Promise<string> {
	await gotoAdmin(page, '/de/admin/tokens/new');

	await page.getByTestId('token-name').fill(`e2e-${randomUUID().slice(0, 8)}`);
	for (const capability of capabilities) {
		await page.getByTestId(`token-capability-${capability}`).check();
	}
	await submitAndWait(page, 'token-create', '/admin/tokens/new');

	const token = (await page.getByTestId('token-value').innerText()).trim();
	expect(token).toMatch(/^tc_[A-Z2-7]{8}_[A-Z2-7]{52}$/);

	return token;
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
	const token = await mintTokenViaAdmin(page, ['activity:read']);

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
	const token = await mintTokenViaAdmin(page, ['activity:read']);

	const response = await request.get('/api/v1/activity?cursor=42', {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(response.status()).toBe(400);
});

test('refuses a token without the capability', async ({ page, request }) => {
	await signInAsAdmin(page);
	const token = await mintTokenViaAdmin(page, ['facts:write']);

	const response = await request.get('/api/v1/activity', {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(response.status()).toBe(403);
});

test('an admin revokes a token and the API stops accepting it', async ({ page, request }) => {
	await signInAsAdmin(page);
	const token = await mintTokenViaAdmin(page, ['activity:read']);

	const authorization = { authorization: `Bearer ${token}` };
	expect((await request.get('/api/v1/activity', { headers: authorization })).status()).toBe(200);

	await gotoAdmin(page, '/de/admin/tokens');
	const row = page.locator('[data-testid^="token-revoke-"]').first();
	await row.click();
	await expect(page.locator('[data-testid^="token-state-"]').first()).toHaveText(/Entzogen/);

	// Revocation is what the API reads, not a cached decision in the guard.
	expect((await request.get('/api/v1/activity', { headers: authorization })).status()).toBe(401);
});
