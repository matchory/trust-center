import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { oauthClient, oauthGrant, oauthToken } from '../../src/lib/server/db/schema';
import { signInAsAdmin } from '../helpers/admin';

/**
 * Connecting an agent (operations spec §Identity and OAuth), through the real
 * console and sign-in. The client's metadata document is seeded as already
 * fetched: the e2e server cannot reach a public address, and the fetch and its
 * guard are `oauth-clients.test.ts`'s.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");

const REDIRECT = 'http://127.0.0.1:53682/callback';
let db: Db;
let closeDb: () => Promise<void>;
let clientIdUrl: string;
let clientRowId: string;
let host: string;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	host = `agent-${randomUUID().slice(0, 8)}.example`;
	clientIdUrl = `https://${host}/oauth/client.json`;
	const [row] = await db
		.insert(oauthClient)
		.values({
			clientIdUrl,
			host,
			metadata: {
				client_id: clientIdUrl,
				client_name: 'Claude Code',
				client_uri: `https://${host}/about`,
				redirect_uris: [REDIRECT]
			},
			fetchedAt: new Date(),
			cacheUntil: new Date(Date.now() + 3_600_000)
		})
		.returning();
	clientRowId = row!.id;
});

test.afterAll(async () => {
	const grants = await db
		.select({ id: oauthGrant.id })
		.from(oauthGrant)
		.where(eq(oauthGrant.clientId, clientRowId));
	const ids = grants.map((grant) => grant.id);
	if (ids.length > 0) {
		await db.delete(oauthToken).where(inArray(oauthToken.grantId, ids));
		await db.delete(oauthGrant).where(inArray(oauthGrant.id, ids));
	}
	await db.delete(oauthClient).where(eq(oauthClient.id, clientRowId));
	await closeDb();
});

function query(state: string) {
	const verifier = randomBytes(32).toString('base64url');
	return new URLSearchParams({
		response_type: 'code',
		client_id: clientIdUrl,
		redirect_uri: REDIRECT,
		code_challenge: createHash('sha256').update(verifier).digest('base64url'),
		code_challenge_method: 'S256',
		state,
		resource: `${new URL(test.info().project.use.baseURL!).origin}/mcp`
	}).toString();
}

test('consent page names the client, where approving leads, and the role', async ({ page }) => {
	await signInAsAdmin(page);
	await page.goto(`/en/admin/oauth/consent?${query('s1')}`);

	// The client as its document declares itself, with its homepage.
	await expect(page.getByTestId('consent-heading')).toContainText(
		/^Claude Code wants to access (this trust center|the trust center of .+)$/
	);
	await expect(page.getByTestId('consent-client-name')).toHaveText('Claude Code');
	const homepage = page.getByTestId('consent-homepage');
	await expect(homepage).toHaveAttribute('href', `https://${host}/about`);
	await expect(homepage).toHaveAttribute('rel', 'noopener noreferrer nofollow');
	await expect(homepage).toHaveAttribute('target', '_blank');
	// What the client cannot choose: the destination in bold, both addresses in full.
	const destination = page.getByTestId('consent-redirect-host');
	await expect(destination).toHaveText('127.0.0.1:53682');
	expect(await destination.evaluate((node) => node.tagName)).toBe('STRONG');
	await expect(page.getByTestId('consent-destination')).toContainText(
		'After approval you will be redirected to 127.0.0.1:53682. Only approve if you recognise and trust this destination.'
	);
	await expect(page.getByTestId('consent-redirect-uri')).toHaveText(REDIRECT);
	await expect(page.getByTestId('consent-client-id')).toHaveText(clientIdUrl);
	await expect(page.getByTestId('consent-resource')).toHaveText(
		'It connects through the MCP server.'
	);
	await expect(page.getByTestId('consent-body')).toHaveText(
		'It will be able to do everything you can do as Administrator in this trust center, or less if your role here is lowered, until you disconnect it, your account here is disabled or loses its access, or you have not signed in for 7 days.'
	);
});

test('approve issues a code to the redirect URI', async ({ page }) => {
	await page.route('http://127.0.0.1:53682/**', (route) => route.fulfill({ body: 'agent' }));
	await signInAsAdmin(page);
	await page.goto(`/oauth/authorize?${query('s2')}`);

	await page.getByTestId('consent-approve').click();

	await page.waitForURL(/^http:\/\/127\.0\.0\.1:53682\/callback\?/);
	const callback = new URL(page.url());
	expect(callback.searchParams.get('code')).toMatch(/^tcc_/);
	expect(callback.searchParams.get('state')).toBe('s2');
	expect(callback.searchParams.get('iss')).toBe(new URL(test.info().project.use.baseURL!).origin);
	const grants = await db.select().from(oauthGrant).where(eq(oauthGrant.clientId, clientRowId));
	expect(grants.some((grant) => grant.clientHost === host)).toBe(true);
});

test('deny returns access_denied', async ({ page }) => {
	await page.route('http://127.0.0.1:53682/**', (route) => route.fulfill({ body: 'agent' }));
	await signInAsAdmin(page);
	await page.goto(`/oauth/authorize?${query('s3')}`);

	await page.getByTestId('consent-deny').click();

	await page.waitForURL(/^http:\/\/127\.0\.0\.1:53682\/callback\?/);
	const callback = new URL(page.url());
	expect(callback.searchParams.get('error')).toBe('access_denied');
	expect(callback.searchParams.get('state')).toBe('s3');
	expect(callback.searchParams.get('code')).toBeNull();
});

test('authorize without a staff session goes through sign-in and back to consent', async ({
	page
}) => {
	await page.goto(`/oauth/authorize?${query('s4')}`);

	// The dev identity provider's form, as signInAs fills it.
	await page.getByPlaceholder('Enter any login').fill(`admin${test.info().parallelIndex}`);
	await page.getByPlaceholder('and password').fill('any-password');
	await page.getByRole('button', { name: /sign-?in|continue|login/i }).click();
	const idpConsent = page.getByRole('button', { name: /continue|authorize|allow/i });
	if (await idpConsent.isVisible().catch(() => false)) await idpConsent.click();

	await expect(page).toHaveURL(/\/admin\/oauth\/consent\?/, { timeout: 20_000 });
	await expect(page.getByTestId('consent-client-id')).toContainText(host);
});

test('a consent form not issued to this session is refused', async ({ page, request }) => {
	await signInAsAdmin(page);
	await page.goto(`/en/admin/oauth/consent?${query('s5')}`);
	const cookies = await page.context().cookies();
	const forged = await request.post(`/en/admin/oauth/consent?/approve`, {
		form: { request: query('s5'), token: 'forged' },
		headers: {
			cookie: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; '),
			origin: new URL(test.info().project.use.baseURL!).origin
		},
		maxRedirects: 0
	});
	expect(forged.status()).toBe(403);
});

// A double click sends the form twice; the second is the same consent, not a
// second connection (`OPS-1A-MINORS`).
test('a consent form submitted twice creates one grant', async ({ page }) => {
	await signInAsAdmin(page);
	const request = query('s6');
	await page.goto(`/en/admin/oauth/consent?${request}`);
	const form = page.locator('form', { has: page.getByTestId('consent-approve') });
	const body = {
		request: await form.locator('input[name="request"]').inputValue(),
		token: await form.locator('input[name="token"]').inputValue()
	};
	const approve = () =>
		page.request.post(`/en/admin/oauth/consent?${body.request}&/approve`, {
			form: body,
			headers: { origin: new URL(test.info().project.use.baseURL!).origin },
			maxRedirects: 0
		});

	const answers = await Promise.all([approve(), approve()]);

	for (const answer of answers) expect(answer.status()).toBe(200);
	const codes = await db
		.select({ grantId: oauthToken.grantId })
		.from(oauthToken)
		.where(
			and(
				eq(oauthToken.kind, 'code'),
				eq(oauthToken.codeChallenge, new URLSearchParams(request).get('code_challenge')!)
			)
		);
	expect(codes).toHaveLength(2);
	expect(new Set(codes.map((code) => code.grantId)).size).toBe(1);
});
