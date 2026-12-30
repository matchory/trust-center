import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	chatAccount,
	chatLinkCode,
	control,
	controlGroup,
	oauthClient,
	oauthGrant,
	oauthToken,
	pendingAction
} from '../../src/lib/server/db/schema';
import { tokenDigest } from '../../src/lib/server/crypto/token';
import { namedControlGroup } from '../helpers/controls';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';
import { signedSlackRequest } from '../helpers/slack';

/**
 * The client document is seeded as already fetched: the server cannot reach a public address. Calls
 * carry no `Origin`, as a terminal's do not.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");

const REDIRECT = 'http://127.0.0.1:53682/callback';
let db: Db;
let closeDb: () => Promise<void>;
let clientIdUrl: string;
let clientRowId: string;
let groupId: string;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	const host = `api-only-${randomUUID().slice(0, 8)}.example`;
	clientIdUrl = `https://${host}/oauth/client.json`;
	const [row] = await db
		.insert(oauthClient)
		.values({
			clientIdUrl,
			host,
			metadata: { client_id: clientIdUrl, client_name: 'Terminal', redirect_uris: [REDIRECT] },
			fetchedAt: new Date(),
			cacheUntil: new Date(Date.now() + 3_600_000)
		})
		.returning();
	clientRowId = row!.id;
	groupId = await namedControlGroup(db, `api-only-${randomUUID().slice(0, 8)}`);
});

test.afterAll(async () => {
	const grants = await db
		.select({ id: oauthGrant.id })
		.from(oauthGrant)
		.where(eq(oauthGrant.clientId, clientRowId));
	const ids = grants.map((grant) => grant.id);
	if (ids.length > 0) {
		await db.delete(pendingAction).where(inArray(pendingAction.grantId, ids));
		await db.delete(oauthToken).where(inArray(oauthToken.grantId, ids));
		await db.delete(oauthGrant).where(inArray(oauthGrant.id, ids));
	}
	await db.delete(oauthClient).where(eq(oauthClient.id, clientRowId));
	await db.delete(control).where(eq(control.groupId, groupId));
	await db.delete(controlGroup).where(eq(controlGroup.id, groupId));
	await closeDb();
});

const base = () => new URL(test.info().project.use.baseURL!).origin;

function authorization(resource: string, state: string) {
	const verifier = randomBytes(32).toString('base64url');
	const query = new URLSearchParams({
		response_type: 'code',
		client_id: clientIdUrl,
		redirect_uri: REDIRECT,
		code_challenge: createHash('sha256').update(verifier).digest('base64url'),
		code_challenge_method: 'S256',
		state,
		resource
	});
	return { query: query.toString(), verifier };
}

test('with only the API on, no spelling of /mcp reaches its route', async ({ request }) => {
	for (const [method, path] of [
		['POST', '/mcp'],
		['GET', '/.well-known/oauth-protected-resource/%6Dcp']
	] as const) {
		const response = await request.fetch(path, {
			method,
			headers: { authorization: 'Bearer tca_any', 'content-type': 'application/json' },
			maxRedirects: 0
		});
		expect(response.status(), `${method} ${path}`).toBe(404);
	}
});

test('with only the API on, an authorization request for /mcp is refused', async ({ request }) => {
	const { query } = authorization(`${base()}/mcp`, 'mcp');
	const response = await request.get(`/auth/oauth/authorize?${query}`, { maxRedirects: 0 });

	expect(response.status()).toBe(303);
	const location = new URL(response.headers()['location']!);
	expect(`${location.origin}${location.pathname}`).toBe(REDIRECT);
	expect(location.searchParams.get('error')).toBe('invalid_target');
	expect(location.searchParams.get('code')).toBeNull();
});

test('an agent connects to the REST API, writes, and waits for its person', async ({
	page,
	request
}) => {
	await page.route('http://127.0.0.1:53682/**', (route) => route.fulfill({ body: 'agent' }));
	await signInAsAdmin(page);
	const { query, verifier } = authorization(`${base()}/api/v2`, 'api');
	await page.goto(`/auth/oauth/authorize?${query}`);
	await page.getByTestId('consent-approve').click();
	await page.waitForURL(/^http:\/\/127\.0\.0\.1:53682\/callback\?/);
	const code = new URL(page.url()).searchParams.get('code');
	expect(code).toMatch(/^tcc_/);

	const exchanged = await request.post('/auth/oauth/token', {
		form: {
			grant_type: 'authorization_code',
			code: code!,
			code_verifier: verifier,
			redirect_uri: REDIRECT,
			client_id: clientIdUrl
		}
	});
	expect(exchanged.status()).toBe(200);
	const { access_token: token } = await exchanged.json();
	const bearer = { authorization: `Bearer ${token}` };

	const listed = await request.get('/api/v2/controls', { headers: bearer });
	expect(listed.status()).toBe(200);
	expect(Array.isArray(await listed.json())).toBe(true);

	const insight = await request.get('/api/v2/insights/companies?window=7', { headers: bearer });
	expect(insight.status()).toBe(200);
	expect(await insight.json()).toMatchObject({ period: { days: 7, timezone: 'UTC' } });

	const doomed = await request.post('/api/v2/controls', {
		headers: bearer,
		data: { slug: `api-only-${randomUUID().slice(0, 8)}`, groupId }
	});
	expect(doomed.status()).toBe(200);
	const { id: doomedId } = await doomed.json();
	const deleted = await request.delete(`/api/v2/controls/${doomedId}`, { headers: bearer });
	expect(deleted.status()).toBe(200);
	expect(await deleted.json()).toEqual({ deleted: true });

	// `not_applicable` is never shown, so this row cannot reach the portal the serial specs count.
	const created = await request.post('/api/v2/controls', {
		headers: bearer,
		data: { slug: `api-only-${randomUUID().slice(0, 8)}`, groupId, status: 'not_applicable' }
	});
	expect(created.status()).toBe(200);
	const row = await created.json();
	const publish = await request.put(`/api/v2/controls/${row.id}`, {
		headers: { ...bearer, 'if-match': created.headers()['etag']! },
		data: {
			slug: row.slug,
			groupId,
			status: row.status,
			published: true,
			evidence: [],
			ownerStaffId: null,
			reviewIntervalDays: null
		}
	});
	expect(publish.status()).toBe(202);
	const { status, pendingActionId } = await publish.json();
	expect(status).toBe('waiting');
	const location = publish.headers()['location'];
	expect(location).toBe(`/api/v2/pending-actions/${pendingActionId}`);

	await gotoAdmin(page, '/en/admin/agents');
	await expect(page.getByTestId('agents-intro')).toBeVisible();
	await expect(page.getByTestId('agents-setup')).toHaveCount(0);
	await page.getByTestId(`pending-confirm-${pendingActionId}`).click();
	await expect(page.getByTestId(`pending-${pendingActionId}`)).toHaveCount(0);

	// The row leaving the page is not the decision landing, so the answer is polled.
	await expect
		.poll(async () => (await (await request.get(location!, { headers: bearer })).json()).state)
		.toBe('confirmed');
	const [after] = await db
		.select({ published: control.published })
		.from(control)
		.where(eq(control.id, row.id));
	expect(after!.published).toBe(true);
});

test('a person connects a Slack account with a code, and disconnects it', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/chat-account');
	await expect(page.getByTestId('admin-nav-chat-account')).toBeVisible();
	await page.getByTestId('chat-code-create').click();
	const code = await page.getByTestId('chat-code-value').innerText();

	expect(code).toMatch(/^\w{5}-\w{5}$/);

	// Entering the code goes through Slack, which this server cannot reach.
	const [person] = await db
		.select({ staffId: chatLinkCode.staffUserId })
		.from(chatLinkCode)
		.where(eq(chatLinkCode.codeHash, tokenDigest(code.replace('-', ''))));
	const userId = `U${randomUUID().slice(0, 8)}`;
	await db
		.insert(chatAccount)
		.values({ staffUserId: person!.staffId, kind: 'slack', tenantId: 'T1', userId });

	await page.getByTestId('chat-code-done').click();
	await expect(page.getByTestId('chat-code')).toHaveCount(0);
	await expect(page.getByTestId('chat-account-slack')).toContainText(userId);
	await page.getByTestId('chat-unlink-slack').click();
	await page.getByTestId('chat-unlink-slack-confirm').click();
	await expect(page.getByTestId('chat-accounts-empty')).toBeVisible();
});

test('a Slack request that is no form is refused unread', async ({ request }) => {
	const { headers } = signedSlackRequest({});
	const response = await request.post('/api/chat/slack', {
		headers: { ...headers, 'content-type': 'application/octet-stream' },
		data: Buffer.alloc(1024 * 1024)
	});
	expect(response.status()).toBe(415);
});

test('a Slack request without a signature is refused under every spelling of its path', async ({
	request
}) => {
	const { data, headers } = signedSlackRequest({});
	const unsigned = { data, headers: { 'content-type': headers['content-type'] } };
	for (const path of ['/api/chat/slack', '/api/%63hat/slack']) {
		for (const sent of [unsigned, signedSlackRequest({}, 'y'.repeat(32))]) {
			expect((await request.post(path, sent)).status(), path).toBe(401);
		}
	}
	const signed = await request.post('/api/chat/slack', signedSlackRequest({}));
	expect(signed.status()).toBe(200);
	expect(signed.headers()['set-cookie']).toBeUndefined();
});

test('a Teams activity without a token of Microsoft is refused', async ({ request }) => {
	const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
	const forged = `${part({ alg: 'none' })}.${part({ iss: 'https://evil.example' })}.x`;
	for (const authorization of ['', `Bearer ${forged}`]) {
		const response = await request.post('/api/chat/teams', {
			headers: { authorization },
			data: { type: 'invoke' }
		});
		expect(response.status()).toBe(401);
	}
});
