import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	oauthClient,
	oauthGrant,
	oauthRegisteredClient,
	oauthToken
} from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAs, signInAsAdmin, submitAndWait } from '../helpers/admin';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");

let db: Db;
let closeDb: () => Promise<void>;
const names: string[] = [];

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	const rows =
		names.length === 0
			? []
			: await db
					.select({ id: oauthRegisteredClient.id, clientId: oauthRegisteredClient.clientId })
					.from(oauthRegisteredClient)
					.where(inArray(oauthRegisteredClient.name, names));
	const clientIds = rows.map((row) => row.clientId);
	if (clientIds.length > 0) {
		const grants = await db
			.select({ id: oauthGrant.id })
			.from(oauthGrant)
			.where(inArray(oauthGrant.clientId, clientIds));
		const ids = grants.map((grant) => grant.id);
		if (ids.length > 0) {
			await db.delete(oauthToken).where(inArray(oauthToken.grantId, ids));
			await db.delete(oauthGrant).where(inArray(oauthGrant.id, ids));
		}
		await db
			.delete(oauthRegisteredClient)
			.where(inArray(oauthRegisteredClient.clientId, clientIds));
		await db.delete(oauthClient).where(inArray(oauthClient.id, clientIds));
	}
	await closeDb();
});

const basic = (id: string, secret: string) => ({
	authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`
});

test('an admin registers a client with a secret, and an agent connects with it', async ({
	page,
	request
}) => {
	const name = `Vendor agent ${randomUUID().slice(0, 8)}`;
	const redirect = `https://vendor-${randomUUID().slice(0, 8)}.example/oauth-redirect`;
	names.push(name);
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/agents');

	await expect(page.getByTestId('agent-client-form')).toHaveCount(0);
	await page.getByTestId('agent-client-add').click();
	await page.getByTestId('agent-client-name').fill(name);
	await page.getByTestId('agent-client-register').click();
	await expect(page.getByTestId('agent-client-secret')).toContainText(`Client secret for ${name}`);
	const secret = (await page.getByTestId('agent-client-secret-value').innerText()).trim();
	expect(secret).toMatch(/^tcs_/);

	const [row] = await db
		.select({ id: oauthRegisteredClient.id, clientId: oauthRegisteredClient.clientId })
		.from(oauthRegisteredClient)
		.where(eq(oauthRegisteredClient.name, name));
	const client = page.getByTestId(`agent-client-${row!.id}`);
	const clientId = (await page.getByTestId(`agent-client-id-${row!.id}`).innerText()).trim();
	expect(clientId).toMatch(/^tcagent_/);
	await expect(client).toContainText(
		'No address yet: nobody can connect through this client until it has one.'
	);

	const authorize = `/auth/oauth/authorize?${new URLSearchParams({
		response_type: 'code',
		client_id: clientId,
		redirect_uri: redirect,
		state: 'r1'
	})}`;
	expect((await page.request.get(authorize, { maxRedirects: 0 })).status()).toBe(400);

	await page.getByTestId('agent-client-secret-done').click();
	await page.waitForURL((url) => url.search === '');
	await expect(page.getByTestId(`agent-client-${row!.id}`)).toBeVisible();
	await expect(page.getByTestId('agent-client-secret')).toHaveCount(0);

	await page.getByTestId(`agent-client-redirect-${row!.id}`).fill('http://vendor.example/cb');
	await submitAndWait(page, `agent-client-redirect-save-${row!.id}`, '?/setRedirect');
	await expect(page.getByTestId(`error-client-redirect-${row!.id}`)).toBeVisible();
	await page.getByTestId(`agent-client-redirect-${row!.id}`).fill(redirect);
	await submitAndWait(page, `agent-client-redirect-save-${row!.id}`, '?/setRedirect');
	await expect(page.getByTestId(`agent-client-address-${row!.id}`)).toHaveText(redirect);
	await expect(page.getByTestId(`agent-client-redirect-${row!.id}`)).toBeHidden();
	await page.getByTestId(`agent-client-change-${row!.id}`).click();
	await expect(
		client.getByText('Saving another address ends every connection made through this client.')
	).toBeVisible();
	await page.getByTestId(`agent-client-redirect-${row!.id}`).fill('http://vendor.example/cb');
	await submitAndWait(page, `agent-client-redirect-save-${row!.id}`, '?/setRedirect');
	await expect(page.getByTestId(`error-client-redirect-${row!.id}`)).toBeVisible();

	await page.route(`${new URL(redirect).origin}/**`, (route) => route.fulfill({ body: 'vendor' }));
	await page.goto(authorize);
	await expect(page.getByTestId('consent-client-name')).toHaveText(name);
	await page.getByTestId('consent-approve').click();
	await page.waitForURL((url) => url.href.startsWith(`${redirect}?`));
	const code = new URL(page.url()).searchParams.get('code')!;
	expect(new URL(page.url()).searchParams.get('state')).toBe('r1');

	const exchange = { grant_type: 'authorization_code', code, redirect_uri: redirect };
	const wrong = await request.post('/auth/oauth/token', {
		form: exchange,
		headers: basic(clientId, `${secret}x`)
	});
	expect(wrong.status()).toBe(401);
	expect((await wrong.json()).error).toBe('invalid_client');

	const issued = await request.post('/auth/oauth/token', {
		form: exchange,
		headers: basic(clientId, secret)
	});
	expect(issued.status()).toBe(200);
	const tokens = (await issued.json()) as { access_token: string; refresh_token: string };

	const call = await request.post('/mcp', {
		headers: {
			authorization: `Bearer ${tokens.access_token}`,
			accept: 'application/json, text/event-stream',
			'content-type': 'application/json'
		},
		data: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
	});
	expect(call.status()).toBe(200);

	await gotoAdmin(page, '/en/admin/agents');
	await expect(page.getByTestId(`agent-client-${row!.id}`)).toContainText('Connections: 1');
	await page.getByTestId(`agent-client-replace-${row!.id}`).click();
	await expect(client).toContainText('Replacing the secret stops the current one at once');
	await page.getByTestId(`agent-client-replace-${row!.id}-confirm`).click();
	await expect(page.getByTestId('agent-client-secret')).toBeVisible();
	const replaced = (await page.getByTestId('agent-client-secret-value').innerText()).trim();
	expect(replaced).not.toBe(secret);

	const renew = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token };
	const stale = await request.post('/auth/oauth/token', {
		form: renew,
		headers: basic(clientId, secret)
	});
	expect(stale.status()).toBe(401);
	const renewed = await request.post('/auth/oauth/token', {
		form: { ...renew, client_id: clientId, client_secret: replaced }
	});
	expect(renewed.status()).toBe(200);

	await page.getByTestId('agent-client-secret-done').click();
	await page.waitForURL((url) => url.search === '');
	await page.getByTestId(`agent-client-delete-${row!.id}`).click();
	await expect(page.getByTestId(`agent-client-${row!.id}`)).toContainText(
		`Delete “${name}”? Every connection made through it ends`
	);
	await submitAndWait(page, `agent-client-delete-${row!.id}-confirm`, '?/deleteClient');
	await expect(page.getByTestId('agents-clients')).toBeVisible();
	await expect(page.getByTestId(`agent-client-${row!.id}`)).toHaveCount(0);

	const [grant] = await db
		.select({ reason: oauthGrant.revokedReason })
		.from(oauthGrant)
		.where(eq(oauthGrant.clientId, row!.clientId));
	expect(grant!.reason).toBe('client_deleted');
	const after = await request.post('/auth/oauth/token', {
		form: { ...renew, refresh_token: ((await renewed.json()) as typeof tokens).refresh_token },
		headers: basic(clientId, replaced)
	});
	expect(after.status()).toBe(401);
});

test('an approver sees no clients panel, and cannot register one', async ({ page }) => {
	const account = `approver${test.info().parallelIndex}`;
	await signInAs(page, account);
	await gotoAdmin(page, '/en/admin/agents?connect');
	await expect(page.getByTestId('agents-setup')).toBeVisible();
	await expect(page.getByTestId('agents-clients')).toHaveCount(0);

	const refused = await page.request.post('/en/admin/agents?/registerClient', {
		form: { name: 'Not allowed' },
		headers: { origin: new URL(test.info().project.use.baseURL!).origin }
	});
	expect(refused.status()).toBe(403);
});
