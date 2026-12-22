import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from './fixtures';
import { gotoAdmin, signInAs, signInAsAdmin, submitAndWait } from '../helpers/admin';

const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';

/**
 * Through the real console page: a secret inserted by a fixture would not prove
 * the surface that creates it. The deployment holds at most two live secrets, so
 * every test that creates one revokes it.
 */
async function createSecretViaAdmin(page: Page): Promise<string> {
	await gotoAdmin(page, '/de/admin/settings/sign-in');
	await submitAndWait(page, 'scim-secret-create', '/admin/settings/sign-in');

	const secret = (await page.getByTestId('scim-secret-value').innerText()).trim();
	expect(secret).toMatch(/^tcsc_[A-Za-z0-9_-]{43}$/);
	// Dismissed by a real navigation, after which nothing can show it again.
	await page.getByTestId('scim-secret-done').click();
	await expect(page.getByTestId('scim-secret-value')).toHaveCount(0);

	return secret;
}

async function revokeSecretsViaAdmin(page: Page): Promise<void> {
	await gotoAdmin(page, '/de/admin/settings/sign-in');
	// Each revoke opens a confirmation first, which says what stops working.
	const revoke = page.locator('summary[data-testid^="scim-secret-revoke-"]');
	for (let left = await revoke.count(); left > 0; left--) {
		const testId = (await revoke.first().getAttribute('data-testid'))!;
		await revoke.first().click();
		await expect(page.getByText('kann ab sofort keine Konten mehr anlegen')).toBeVisible();
		await page.getByTestId(`${testId}-confirm`).click();
		await expect(revoke).toHaveCount(left - 1);
		// None left to go to: the page's heading takes the focus.
		if (left === 1) await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
	}
}

// One after the other: the tests share the deployment's two live secrets.
test.describe.configure({ mode: 'serial' });

test('refuses SCIM to a missing, an unknown and a revoked secret', async ({ page, request }) => {
	const anonymous = await request.get('/auth/scim/Users');
	expect(anonymous.status()).toBe(401);
	// The error schema, not SvelteKit's `{ message }`: a SCIM client reports
	// what it can read, and an operator debugging provisioning reads that.
	expect((await anonymous.json()).schemas).toEqual([ERROR_SCHEMA]);

	const unknown = await request.get('/auth/scim/Users', {
		headers: { authorization: 'Bearer tcsc_made-up' }
	});
	expect(unknown.status()).toBe(401);

	await signInAsAdmin(page);
	const headers = { authorization: `Bearer ${await createSecretViaAdmin(page)}` };
	expect((await request.get('/auth/scim/Users', { headers })).status()).toBe(200);
	// It opens SCIM and nothing else.
	expect((await request.get('/api/v2/activity', { headers })).status()).toBe(401);

	await revokeSecretsViaAdmin(page);
	expect((await request.get('/auth/scim/Users', { headers })).status()).toBe(401);
});

/**
 * Issue #5's whole argument, end to end: a staff member with a live session is
 * deactivated at the IdP, and the very next request they make is refused,
 * rather than at the end of SESSION_TTL_HOURS.
 *
 * The leaver is a fresh slot identity of its own (`admin9xxxxx`), never the
 * worker's shared one: this test leaves it deactivated for good.
 */
test('a SCIM deactivation ends a live staff session on its next request', async ({
	page,
	browser,
	request
}) => {
	await signInAsAdmin(page);
	const headers = { authorization: `Bearer ${await createSecretViaAdmin(page)}` };

	const account = `admin9${randomUUID().replace(/\D/g, '').slice(0, 8)}`;
	const userName = `${account}@example.test`;
	const leaver = await browser.newContext();
	const leaverPage = await leaver.newPage();
	await signInAs(leaverPage, account);

	// What Entra ID asks before it creates a user.
	const lookup = await request.get(
		`/auth/scim/Users?filter=${encodeURIComponent(`userName eq "${userName}"`)}`,
		{ headers }
	);
	expect(lookup.status()).toBe(200);
	expect((await lookup.json()).totalResults).toBe(0);

	const created = await request.post('/auth/scim/Users', {
		headers: { ...headers, 'content-type': 'application/scim+json' },
		data: {
			schemas: [USER_SCHEMA],
			userName,
			active: true,
			emails: [{ value: userName, type: 'work', primary: true }]
		}
	});
	expect(created.status()).toBe(201);
	expect(created.headers()['content-type']).toContain('application/scim+json');
	expect(created.headers()['cache-control']).toBe('no-store');
	const user = await created.json();

	// Provisioning alone changes nothing for someone already signed in.
	await gotoAdmin(leaverPage, '/de/admin');
	await expect(leaverPage).toHaveURL(/\/de\/admin$/);

	const deactivated = await request.patch(`/auth/scim/Users/${user.id}`, {
		headers: { ...headers, 'content-type': 'application/scim+json' },
		data: {
			schemas: [PATCH_SCHEMA],
			Operations: [{ op: 'Replace', path: 'active', value: 'False' }]
		}
	});
	expect(deactivated.status()).toBe(200);
	expect((await deactivated.json()).active).toBe(false);

	// The next request. The session no longer validates, so `/admin` sends the
	// leaver to sign in; their IdP session is still live and signs them straight
	// back in, and the callback refuses that login — one navigation that proves
	// both halves, ending on the refusal rather than on any admin page.
	await leaverPage.goto('/de/admin');
	await expect(leaverPage).toHaveURL(/\/auth\/sso\/failed\?reason=scim_inactive$/);
	await expect(leaverPage.getByTestId('root-error-ask-admin')).toBeVisible();
	await expect(leaverPage).not.toHaveURL(/\/admin$/);

	// The record stays, deactivated, for the IdP's next sync to read back.
	const after = await request.get(`/auth/scim/Users/${user.id}`, { headers });
	expect(after.status()).toBe(200);
	expect((await after.json()).active).toBe(false);

	const missing = await request.get(`/auth/scim/Users/${randomUUID()}`, { headers });
	expect(missing.status()).toBe(404);
	expect((await missing.json()).schemas).toEqual([ERROR_SCHEMA]);

	await leaver.close();
	await revokeSecretsViaAdmin(page);
});
