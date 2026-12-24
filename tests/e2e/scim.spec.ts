import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from './fixtures';
import { gotoAdmin, signInAs, signInAsAdmin, submitAndWait } from '../helpers/admin';

const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';

async function createSecretViaAdmin(page: Page): Promise<string> {
	await gotoAdmin(page, '/de/admin/settings/sign-in');
	await submitAndWait(page, 'scim-secret-create', '/admin/settings/sign-in');

	const secret = (await page.getByTestId('scim-secret-value').innerText()).trim();
	expect(secret).toMatch(/^tcsc_[A-Za-z0-9_-]{43}$/);
	await page.getByTestId('scim-secret-done').click();
	await expect(page.getByTestId('scim-secret-value')).toHaveCount(0);

	return secret;
}

async function revokeSecretsViaAdmin(page: Page): Promise<void> {
	await gotoAdmin(page, '/de/admin/settings/sign-in');
	const revoke = page.locator('summary[data-testid^="scim-secret-revoke-"]');
	for (let left = await revoke.count(); left > 0; left--) {
		const testId = (await revoke.first().getAttribute('data-testid'))!;
		await revoke.first().click();
		await expect(page.getByText('kann ab sofort keine Konten mehr anlegen')).toBeVisible();
		await page.getByTestId(`${testId}-confirm`).click();
		await expect(revoke).toHaveCount(left - 1);
		if (left === 1) await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
	}
}

// Serial: the deployment holds at most two live secrets, so each test revokes its own.
test.describe.configure({ mode: 'serial' });

test('refuses SCIM to a missing, an unknown and a revoked secret', async ({ page, request }) => {
	const anonymous = await request.get('/auth/scim/Users');
	expect(anonymous.status()).toBe(401);
	expect((await anonymous.json()).schemas).toEqual([ERROR_SCHEMA]);

	const unknown = await request.get('/auth/scim/Users', {
		headers: { authorization: 'Bearer tcsc_made-up' }
	});
	expect(unknown.status()).toBe(401);

	await signInAsAdmin(page);
	const headers = { authorization: `Bearer ${await createSecretViaAdmin(page)}` };
	expect((await request.get('/auth/scim/Users', { headers })).status()).toBe(200);
	expect((await request.get('/api/v2/activity', { headers })).status()).toBe(401);

	await revokeSecretsViaAdmin(page);
	expect((await request.get('/auth/scim/Users', { headers })).status()).toBe(401);
});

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

	// The IdP session is still live and signs them back in; the callback refuses that login.
	await leaverPage.goto('/de/admin');
	await expect(leaverPage).toHaveURL(/\/auth\/sso\/failed\?reason=scim_inactive$/);
	await expect(leaverPage.getByTestId('root-error-ask-admin')).toBeVisible();
	await expect(leaverPage).not.toHaveURL(/\/admin$/);

	const after = await request.get(`/auth/scim/Users/${user.id}`, { headers });
	expect(after.status()).toBe(200);
	expect((await after.json()).active).toBe(false);

	const missing = await request.get(`/auth/scim/Users/${randomUUID()}`, { headers });
	expect(missing.status()).toBe(404);
	expect((await missing.json()).schemas).toEqual([ERROR_SCHEMA]);

	await leaver.close();
	await revokeSecretsViaAdmin(page);
});

test('a change of SCIM groups reaches a live session, and leaving the last one ends it', async ({
	page,
	browser,
	request
}) => {
	await signInAsAdmin(page);
	const headers = {
		authorization: `Bearer ${await createSecretViaAdmin(page)}`,
		'content-type': 'application/scim+json'
	};
	const post = async (path: string, data: object): Promise<string> => {
		const response = await request.post(`/auth/scim/${path}`, { headers, data });
		expect(response.status()).toBe(201);
		return (await response.json()).id;
	};
	const patchGroup = async (id: string, operation: object) => {
		const response = await request.patch(`/auth/scim/Groups/${id}`, {
			headers,
			data: { schemas: [PATCH_SCHEMA], Operations: [operation] }
		});
		expect(response.status()).toBe(204);
	};

	const account = `approver9${randomUUID().replace(/\D/g, '').slice(0, 8)}`;
	const mover = await browser.newContext();
	await signInAs(await mover.newPage(), account);
	const adminPage = () => mover.request.get('/de/admin/settings/sign-in', { maxRedirects: 0 });
	expect((await adminPage()).status()).toBe(403);

	const member = await post('Users', {
		schemas: [USER_SCHEMA],
		userName: `${account}@example.test`
	});
	const other = await post('Users', { schemas: [USER_SCHEMA], userName: `${randomUUID()}@x.test` });
	const groups: string[] = [];
	for (const [displayName, members] of [
		['trust-center-contributors', []],
		['trust-center-approvers', [{ value: member }]],
		['trust-center-admins', [{ value: other }]]
	] as const) {
		groups.push(await post('Groups', { schemas: [GROUP_SCHEMA], displayName, members }));
	}
	const [, approvers, admins] = groups as [string, string, string];

	const found = await request.get(
		`/auth/scim/Groups?excludedAttributes=members&filter=${encodeURIComponent('displayName eq "trust-center-admins"')}`,
		{ headers }
	);
	const list = await found.json();
	expect(list).toMatchObject({ totalResults: 1, Resources: [{ id: admins }] });
	expect(list.Resources[0]).not.toHaveProperty('members');

	await patchGroup(admins, { op: 'Add', path: 'members', value: [{ value: member }] });
	expect((await adminPage()).status()).toBe(200);

	await patchGroup(admins, { op: 'Remove', path: 'members', value: [{ value: member }] });
	expect((await adminPage()).status()).toBe(403);

	await patchGroup(approvers, { op: 'remove', path: `members[value eq "${member}"]` });
	expect((await adminPage()).status()).toBe(303);

	const { authorization } = headers;
	for (const id of groups) {
		const deleted = await request.delete(`/auth/scim/Groups/${id}`, { headers: { authorization } });
		expect(deleted.status()).toBe(204);
	}
	expect((await request.get(`/auth/scim/Groups/${admins}`, { headers })).status()).toBe(404);

	await mover.close();
	await revokeSecretsViaAdmin(page);
});
