import { generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { SignJWT } from 'jose';
import { expect, test } from './fixtures';
import { createControlGroup } from '../../src/lib/server/content/controls';
import { createDb, type Db } from '../../src/lib/server/db';
import { control, controlGroup, servicePrincipal } from '../../src/lib/server/db/schema';
import { createApiClientViaAdmin, gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';

/** Principals are never deleted, so the ones registered here are disabled afterwards. */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");

test.describe.configure({ mode: 'serial' });

let db: Db;
let closeDb: () => Promise<void>;
let groupId: string;
let principalId: string;
let staticPrincipalId: string;
let clientId: string;
let clientSecret: string;
let clientName: string;
let privateKey: KeyObject;

const base = () => new URL(test.info().project.use.baseURL!).origin;
const resource = () => `${base()}/api/v2`;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	groupId = await createControlGroup(db, { slug: `svc-${randomUUID().slice(0, 8)}` });
});

test.afterAll(async () => {
	const registered = [principalId, staticPrincipalId].filter(Boolean);
	if (registered.length > 0) {
		await db
			.update(servicePrincipal)
			.set({ disabledAt: new Date() })
			.where(inArray(servicePrincipal.id, registered));
	}
	await db.delete(control).where(eq(control.groupId, groupId));
	await db.delete(controlGroup).where(eq(controlGroup.id, groupId));
	await closeDb();
});

const basic = () =>
	`Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`;

async function assertion() {
	return new SignJWT({})
		.setProtectedHeader({ alg: 'ES256' })
		.setIssuer(clientId)
		.setSubject(clientId)
		.setAudience(base())
		.setIssuedAt()
		.setExpirationTime('2m')
		.setJti(randomUUID())
		.sign(privateKey);
}

test('an admin registers a client with a secret and a key', async ({ page }) => {
	clientName = `sync-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/api-clients/new');
	await page.getByTestId('api-client-name').fill(clientName);
	for (const scope of ['content:read', 'content:write', 'content:publish']) {
		await page.getByTestId(`api-client-scope-${scope}`).check();
	}
	await page.getByTestId('api-client-strong-confirm').check();
	await page.getByTestId('save-bar-save').click();

	await expect(page).toHaveURL(/\/admin\/api-clients\/[0-9a-f-]{36}\?add=credential$/);
	principalId = new URL(page.url()).pathname.split('/').pop()!;
	clientId = (await page.getByTestId('api-client-id').textContent())!.trim();
	expect(clientId).toMatch(/^tcp_/);
	await expect(page.getByTestId('api-client-last-call')).toHaveText('No call yet');

	await page.getByTestId('credential-secret-add').click();
	await expect(page.getByTestId('credential-secret-value')).toContainText(/^tcs_/);
	clientSecret = (await page.getByTestId('credential-secret-value').textContent())!.trim();

	const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	privateKey = pair.privateKey;
	await gotoAdmin(page, `/en/admin/api-clients/${principalId}?add=credential`);
	await page.getByTestId('credential-kind-key').check();
	await page
		.getByTestId('credential-jwk')
		.fill(JSON.stringify(pair.publicKey.export({ format: 'jwk' })));
	await submitAndWait(page, 'credential-key-add', '?/addKey');
	await expect(page.locator('[data-testid^="credential-row-"]')).toHaveCount(2);
});

test('a secret client gets a token, creates a control and publishes it', async ({
	page,
	request
}) => {
	const issued = await request.post('/auth/oauth/token', {
		headers: { authorization: basic() },
		form: { grant_type: 'client_credentials', resource: resource() }
	});
	expect(issued.status()).toBe(200);
	const { access_token: token } = await issued.json();
	expect(token).toMatch(/^tct_/);
	const bearer = { authorization: `Bearer ${token}` };

	// `not_applicable` is never shown, so this row cannot reach the portal the serial specs count.
	const created = await request.post('/api/v2/controls', {
		headers: bearer,
		data: { slug: `svc-${randomUUID().slice(0, 8)}`, groupId, status: 'not_applicable' }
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
	expect(publish.status()).toBe(200);
	const [after] = await db
		.select({ published: control.published })
		.from(control)
		.where(eq(control.id, row.id));
	expect(after!.published).toBe(true);

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/audit?action=control.published');
	await expect(page.getByText(clientName).first()).toBeVisible();

	await gotoAdmin(page, `/en/admin/api-clients/${principalId}`);
	await expect(page.getByTestId('api-client-last-call')).toHaveText(/\d/);
});

test('a key client gets a token once per assertion', async ({ request }) => {
	const jwt = await assertion();
	const form = {
		grant_type: 'client_credentials',
		resource: resource(),
		client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
		client_assertion: jwt
	};
	const issued = await request.post('/auth/oauth/token', { form });
	expect(issued.status()).toBe(200);
	const { access_token: token } = await issued.json();

	const listed = await request.get('/api/v2/controls', {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(listed.status()).toBe(200);

	const replayed = await request.post('/auth/oauth/token', { form });
	expect(replayed.status()).toBe(401);
	expect(await replayed.json()).toEqual({ error: 'invalid_client' });
});

test('no escaped path or pending action opens to a principal', async ({ request }) => {
	const issued = await request.post('/auth/oauth/token', {
		headers: { authorization: basic() },
		form: { grant_type: 'client_credentials', resource: resource() }
	});
	const { access_token: token } = await issued.json();
	const headers = { authorization: `Bearer ${token}` };

	const mcp = await request.fetch('/%6Dcp', {
		method: 'POST',
		headers: { ...headers, 'content-type': 'application/json' },
		data: {},
		maxRedirects: 0
	});
	expect(mcp.status()).toBe(401);

	const pending = await request.get(`/api/v2/pending-actions/${randomUUID()}`, { headers });
	expect(pending.status()).toBe(403);
});

test('a principal token cannot drive the console', async ({ request }) => {
	const issued = await request.post('/auth/oauth/token', {
		headers: { authorization: basic() },
		form: { grant_type: 'client_credentials', resource: resource() }
	});
	const { access_token: token, scope } = await issued.json();
	expect(scope).toBe('content:read content:write content:publish');
	// Same-origin, so the missing session is what refuses it.
	const headers = { authorization: `Bearer ${token}`, origin: base(), accept: 'text/html' };
	const name = `escalated-${randomUUID().slice(0, 8)}`;
	const attempts: { path: string; form: Record<string, string> }[] = [
		{ path: '/en/admin/api-clients/new?/create', form: { name, scopes: 'content:read' } },
		{ path: '/en/%61dmin/api-clients/new?/create', form: { name, scopes: 'content:read' } },
		{ path: '/en/admin/settings/sign-in?/createSecret', form: {} }
	];
	for (const { path, form } of attempts) {
		const response = await request.post(path, { headers, form, maxRedirects: 0 });
		expect(response.status(), path).toBe(303);
		expect(response.headers()['location'], path).toBe('/auth/sso/login');
	}

	expect(
		await db
			.select({ id: servicePrincipal.id })
			.from(servicePrincipal)
			.where(eq(servicePrincipal.name, name))
	).toEqual([]);
});

test('the revocation endpoint ends a token at once', async ({ request }) => {
	const issued = await request.post('/auth/oauth/token', {
		headers: { authorization: basic() },
		form: { grant_type: 'client_credentials', resource: resource() }
	});
	const { access_token: token } = await issued.json();
	const headers = { authorization: `Bearer ${token}` };
	expect((await request.get('/api/v2/controls', { headers })).status()).toBe(200);

	const revoked = await request.post('/auth/oauth/revoke', { form: { token } });
	expect(revoked.status()).toBe(200);
	expect((await request.get('/api/v2/controls', { headers })).status()).toBe(401);
});

test('the revocation endpoint ends a static secret, and refuses a client secret', async ({
	page,
	request
}) => {
	await signInAsAdmin(page);
	const { token, path } = await createApiClientViaAdmin(page, ['content:read']);
	staticPrincipalId = path.split('/').pop()!;
	const headers = { authorization: `Bearer ${token}` };
	expect((await request.get('/api/v2/controls', { headers })).status()).toBe(200);

	const revoked = await request.post('/auth/oauth/revoke', { form: { token } });
	expect(revoked.status()).toBe(200);
	expect((await request.get('/api/v2/controls', { headers })).status()).toBe(401);

	const refused = await request.post('/auth/oauth/revoke', { form: { token: clientSecret } });
	expect(refused.status()).toBe(400);
	expect((await refused.json()).error).toBe('unsupported_token_type');
	const issued = await request.post('/auth/oauth/token', {
		headers: { authorization: basic() },
		form: { grant_type: 'client_credentials', resource: resource() }
	});
	expect(issued.status()).toBe(200);
});
