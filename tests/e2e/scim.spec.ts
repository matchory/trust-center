import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from './fixtures';
import { gotoAdmin, signInAs, signInAsAdmin, submitAndWait } from '../helpers/admin';
import type { ApiCapability } from '../../src/lib/api-types';

const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';

/**
 * Through the real admin form, as `api.spec.ts` and `facts.spec.ts` do and for
 * their reason: a token minted by a fixture would not prove the surface that
 * mints it. A copy rather than an import because Playwright refuses to let one
 * spec import another.
 */
async function mintTokenViaAdmin(page: Page, capabilities: ApiCapability[]): Promise<string> {
	await gotoAdmin(page, '/de/admin/tokens/new');

	await page.getByTestId('token-name').fill(`e2e-${randomUUID().slice(0, 8)}`);
	for (const capability of capabilities) {
		await page.getByTestId(`token-capability-${capability}`).check();
	}
	await submitAndWait(page, 'token-create', '/admin/tokens');

	const token = (await page.getByTestId('token-value').innerText()).trim();
	expect(token).toMatch(/^tc_[A-Z2-7]{8}_[A-Z2-7]{52}$/);

	return token;
}

test('refuses SCIM to a missing credential and to a token without scim:write', async ({
	page,
	request
}) => {
	const anonymous = await request.get('/api/v1/scim/Users');
	expect(anonymous.status()).toBe(401);
	// The error schema, not SvelteKit's `{ message }`: a SCIM client reports
	// what it can read, and an operator debugging provisioning reads that.
	expect((await anonymous.json()).schemas).toEqual([ERROR_SCHEMA]);

	await signInAsAdmin(page);
	const reader = await mintTokenViaAdmin(page, ['activity:read']);

	const forbidden = await request.get('/api/v1/scim/Users', {
		headers: { authorization: `Bearer ${reader}` }
	});
	expect(forbidden.status()).toBe(403);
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
	const headers = { authorization: `Bearer ${await mintTokenViaAdmin(page, ['scim:write'])}` };

	const account = `admin9${randomUUID().replace(/\D/g, '').slice(0, 8)}`;
	const userName = `${account}@example.test`;
	const leaver = await browser.newContext();
	const leaverPage = await leaver.newPage();
	await signInAs(leaverPage, account);

	// What Entra ID asks before it creates a user.
	const lookup = await request.get(
		`/api/v1/scim/Users?filter=${encodeURIComponent(`userName eq "${userName}"`)}`,
		{ headers }
	);
	expect(lookup.status()).toBe(200);
	expect((await lookup.json()).totalResults).toBe(0);

	const created = await request.post('/api/v1/scim/Users', {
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

	const deactivated = await request.patch(`/api/v1/scim/Users/${user.id}`, {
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
	await expect(leaverPage.getByTestId('root-error-sign-in')).toBeVisible();
	await expect(leaverPage).not.toHaveURL(/\/admin$/);

	// The record stays, deactivated, for the IdP's next sync to read back.
	const after = await request.get(`/api/v1/scim/Users/${user.id}`, { headers });
	expect(after.status()).toBe(200);
	expect((await after.json()).active).toBe(false);

	const missing = await request.get(`/api/v1/scim/Users/${randomUUID()}`, { headers });
	expect(missing.status()).toBe(404);
	expect((await missing.json()).schemas).toEqual([ERROR_SCHEMA]);

	await leaver.close();
});
