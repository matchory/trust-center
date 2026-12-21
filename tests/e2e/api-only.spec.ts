import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createControlGroup } from '../../src/lib/server/content/controls';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	control,
	controlGroup,
	oauthClient,
	oauthGrant,
	oauthToken,
	pendingAction
} from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

/**
 * This project's server sets API_ENABLED and leaves MCP_ENABLED unset, so the
 * REST API and the OAuth surface answer and `/mcp` does not. The client's
 * metadata document is seeded as already fetched, as in oauth-consent.spec.ts:
 * the e2e server cannot reach a public address.
 *
 * The calls below send no `Origin`, and the delete no `Content-Type`, because
 * that is what a terminal sends: the cross-site form check must let such a
 * write through to the bearer check on `/api/v2` and nowhere else.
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
	groupId = await createControlGroup(db, { slug: `api-only-${randomUUID().slice(0, 8)}` });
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

	// Refused to the client's redirect, which the client document vouches for.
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
	// Sign in, consent, and take the code from the redirect.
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

	// A bodiless delete from a terminal: no Content-Type, no Origin.
	const doomed = await request.post('/api/v2/controls', {
		headers: bearer,
		data: { slug: `api-only-${randomUUID().slice(0, 8)}`, groupId }
	});
	expect(doomed.status()).toBe(200);
	const { id: doomedId } = await doomed.json();
	const deleted = await request.delete(`/api/v2/controls/${doomedId}`, { headers: bearer });
	expect(deleted.status()).toBe(200);
	expect(await deleted.json()).toEqual({ deleted: true });

	// A publish waits for the person: 202, and where to read what became of it.
	// `not_applicable` is outside SHOWN_CONTROL_STATUSES, so even published and
	// confirmed this row never reaches the portal the serial specs count.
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
			position: row.position,
			published: true,
			evidence: []
		}
	});
	expect(publish.status()).toBe(202);
	const { status, pendingActionId } = await publish.json();
	expect(status).toBe('waiting');
	const location = publish.headers()['location'];
	expect(location).toBe(`/api/v2/pending-actions/${pendingActionId}`);

	await gotoAdmin(page, '/en/admin/agents');
	await page.getByTestId(`pending-confirm-${pendingActionId}`).click();
	await expect(page.getByTestId(`pending-${pendingActionId}`)).toHaveCount(0);

	// The row leaving the page is not the decision landing: poll the answer.
	await expect
		.poll(async () => (await (await request.get(location!, { headers: bearer })).json()).state)
		.toBe('confirmed');
	const [after] = await db
		.select({ published: control.published })
		.from(control)
		.where(eq(control.id, row.id));
	expect(after!.published).toBe(true);
});
