import { expect, test } from './fixtures';
import { signInAsAdmin } from '../helpers/admin';
import { and, eq, gte } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRule,
	auditEvent,
	documentCategory,
	document,
	documentFile
} from '../../src/lib/server/db/schema';
import {
	addDocumentFile,
	createCategory,
	createDocument,
	setCategoryTranslation,
	setDocumentTranslation,
	updateDocument
} from '../../src/lib/server/content/documents';
import { createAnswer, setAnswerTranslation } from '../../src/lib/server/content/answers';
import { createLocalStorage, newStorageKey } from '../../src/lib/server/storage/local';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';
import { SESSION_COOKIE } from '../../src/lib/server/auth/session';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is not set — see .env.example');

const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

let db: Db;
let closeDb: () => Promise<void>;
let answerCategoryId: string | undefined;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));

	const categoryId = await createCategory(db, { slug: 'security-fixture', position: 99 });
	await setCategoryTranslation(db, categoryId, 'de', { name: 'Sicherheits-Fixture' });
	await setCategoryTranslation(db, categoryId, 'en', { name: 'Security fixture' });

	for (const [slug, tier] of [
		['public-fixture', 'public'],
		['gated-fixture', 'request'],
		// 3b honours this tier, so every guarantee below has to hold for it too —
		// a tier that became reachable without being added here would be covered
		// by nothing.
		['nda-fixture', 'nda']
	] as const) {
		const id = await createDocument(db, { slug, categoryId, tier, position: 0 });
		await setDocumentTranslation(db, id, 'de', { title: `Fixture ${slug}`, summary: null });
		await setDocumentTranslation(db, id, 'en', { title: `Fixture ${slug}`, summary: null });
		await updateDocument(db, id, { status: 'published' });
	}

	// An empty section answers 404 (portal design spec §6.1), and the cookie case
	// below asserts `/de/faq` renders: it needs a public answer of its own rather
	// than whichever spec happened to publish one first.
	answerCategoryId = await insertAnswerCategory(db, 'security-fixture', {
		slug: 'security-fixture',
		names: { de: 'Security fixture', en: 'Security fixture' }
	});
	const answerId = await createAnswer(db, {
		slug: 'security-fixture-answer',
		categoryId: answerCategoryId,
		published: true,
		tier: 'public'
	});
	for (const locale of ['de', 'en']) {
		await setAnswerTranslation(db, answerId, locale, {
			question: 'Fixture question',
			answer: 'Fixture answer'
		});
	}

	const storage = createLocalStorage(process.env.STORAGE_DIR ?? './data/storage');

	for (const slug of ['public-fixture', 'gated-fixture', 'nda-fixture']) {
		const [row] = await db
			.select({ id: document.id })
			.from(document)
			.where(eq(document.slug, slug));
		if (!row) throw new Error(`fixture document ${slug} missing`);

		const key = newStorageKey();
		const stored = await storage.put(key, new TextEncoder().encode(`%PDF-1.7 ${slug}`));

		await addDocumentFile(db, {
			documentId: row.id,
			locale: 'de',
			storageKey: stored.key,
			sha256: stored.sha256,
			sizeBytes: stored.size,
			filename: `${slug}.pdf`,
			contentType: 'application/pdf',
			validFrom: null,
			validUntil: null,
			uploadedByStaffId: null
		});
	}
});

test.afterAll(async () => {
	// The pool is closed whatever a delete does, so a failed cleanup reports its
	// own error and does not also leave the worker holding open connections.
	try {
		await db.delete(document).where(eq(document.slug, 'public-fixture'));
		await db.delete(document).where(eq(document.slug, 'gated-fixture'));
		await db.delete(document).where(eq(document.slug, 'nda-fixture'));
		await db.delete(documentCategory).where(eq(documentCategory.slug, 'security-fixture'));
		if (answerCategoryId) await deleteAnswerCategories(db, [answerCategoryId]);
	} finally {
		await closeDb();
	}
});

test("a gated document's file never appears in public HTML", async ({ page }) => {
	// Phase 2 names a gated document so a visitor can ask for it — a trust
	// centre that cannot say a SOC 2 report exists is not doing its job. What
	// stays secret is the file id, because that *is* the download URL.
	const [file] = await db
		.select({ id: documentFile.id })
		.from(documentFile)
		.innerJoin(document, eq(documentFile.documentId, document.id))
		.where(eq(document.slug, 'gated-fixture'));
	if (!file) throw new Error('fixture file missing — check beforeAll');

	await page.goto('/de/documents');

	await expect(page.getByTestId('document-public-fixture')).toBeVisible();
	await expect(page.getByTestId('document-gated-fixture')).toBeVisible();
	await expect(page.getByTestId('request-access-gated-fixture')).toBeVisible();

	await expect(page.getByTestId('download-gated-fixture')).toHaveCount(0);
	expect(await page.content()).not.toContain(file.id);
});

test("an nda-tier document's file never appears in public HTML either", async ({ page }) => {
	// The same guarantee at the tier 3b made reachable. It is named, and it now
	// offers a route to ask — but the file id is still the download URL, and it
	// stays out of the page.
	const [file] = await db
		.select({ id: documentFile.id })
		.from(documentFile)
		.innerJoin(document, eq(documentFile.documentId, document.id))
		.where(eq(document.slug, 'nda-fixture'));
	if (!file) throw new Error('fixture file missing — check beforeAll');

	await page.goto('/de/documents');

	await expect(page.getByTestId('document-nda-fixture')).toBeVisible();
	await expect(page.getByTestId('request-access-nda-fixture')).toBeVisible();

	await expect(page.getByTestId('download-nda-fixture')).toHaveCount(0);
	expect(await page.content()).not.toContain(file.id);
});

test('serves a public document file and records exactly one audit event', async ({ request }) => {
	const [file] = await db
		.select({ id: documentFile.id, sha256: documentFile.sha256 })
		.from(documentFile)
		.innerJoin(document, eq(documentFile.documentId, document.id))
		.where(eq(document.slug, 'public-fixture'));
	if (!file) throw new Error('fixture file missing — check beforeAll');

	const before = new Date(Date.now() - 2_000);
	const response = await request.get(`/api/documents/${file.id}`);

	expect(response.status()).toBe(200);
	expect(response.headers()['content-disposition']).toMatch(/attachment/);
	// Downloads are audited, so they must not be served from a cache.
	expect(response.headers()['cache-control']).toMatch(/no-store/);

	const events = await db
		.select({ action: auditEvent.action, subjectId: auditEvent.subjectId })
		.from(auditEvent)
		.where(and(gte(auditEvent.at, before), eq(auditEvent.action, 'document.downloaded')));

	expect(events.map((event) => event.subjectId)).toContain(file.id);
});

test('refuses to serve a gated document file', async ({ request }) => {
	// Both gated tiers: the public endpoint matches on `public` alone, so adding
	// a tier must not widen it by omission.
	for (const slug of ['gated-fixture', 'nda-fixture']) {
		const [file] = await db
			.select({ id: documentFile.id })
			.from(documentFile)
			.innerJoin(document, eq(documentFile.documentId, document.id))
			.where(eq(document.slug, slug));
		if (!file) throw new Error(`fixture file ${slug} missing — check beforeAll`);

		const response = await request.get(`/api/documents/${file.id}`);
		expect(response.status(), `${slug} must not be served publicly`).toBe(404);
	}
});

test('exposes no route that serves a storage key directly', async ({ request }) => {
	const [file] = await db
		.select({ storageKey: documentFile.storageKey })
		.from(documentFile)
		.innerJoin(document, eq(documentFile.documentId, document.id))
		.where(eq(document.slug, 'public-fixture'));
	if (!file) throw new Error('fixture file missing — check beforeAll');

	for (const path of [
		`/${file.storageKey}`,
		`/storage/${file.storageKey}`,
		`/api/documents/${file.storageKey}`
	]) {
		expect((await request.get(path)).status()).toBeGreaterThanOrEqual(400);
	}
});

test('the public portal loads no third-party resources', async ({ page, baseURL }) => {
	const foreign: string[] = [];
	const origin = new URL(baseURL ?? 'http://localhost:4173').origin;

	page.on('request', (request) => {
		const url = new URL(request.url());
		// data: and blob: are the page's own bytes, not a third party.
		if (url.protocol === 'data:' || url.protocol === 'blob:') return;
		if (url.origin !== origin) foreign.push(request.url());
	});

	for (const path of ['/de', '/de/documents', '/de/controls']) {
		await page.goto(path);
		await page.waitForLoadState('networkidle');
	}

	expect(foreign).toEqual([]);
});

test('serves a content security policy that permits only same-origin resources', async ({
	request
}) => {
	const response = await request.get('/de');
	const csp = response.headers()['content-security-policy'];

	expect(csp).toBeTruthy();
	expect(csp).toContain("default-src 'self'");
	expect(csp).toContain("frame-ancestors 'none'");
	expect(csp).not.toContain('unsafe-inline');
});

test('a gated document never appears in the sitemap', async ({ request }) => {
	const body = await (await request.get('/sitemap.xml')).text();
	expect(body).not.toContain('gated-fixture');
	expect(body).not.toContain('nda-fixture');
});

test('no public route sets a cookie', async ({ page, context }) => {
	// The permanent half of the guarantee, in one place. Only the gated /access
	// subtree may set a cookie, which is what keeps every public response
	// cacheable without a Vary: Cookie. `/de/access/verify` is listed on
	// purpose: it lives under the gated path but sets its cookie on POST, never
	// on the GET a mail gateway's link scanner might follow.
	//
	// Do not weaken this. A public page that starts setting a cookie is a
	// defect, not a test to update.
	for (const path of [
		'/de',
		'/de/documents',
		'/de/faq',
		'/de/search?q=x',
		'/de/request',
		'/de/subscribe',
		'/de/subscribe/confirm',
		'/de/access/verify',
		// The operator's stylesheet is fetched by every portal page. The font,
		// logo and security.txt routes 404 until a theme or contact is set, so
		// they are asserted with the fixture theme in portal-shell.serial.spec.ts.
		'/branding.css',
		'/healthz'
	]) {
		const response = await page.goto(path);
		// Asserted so a route that 500s cannot pass this test by setting no
		// cookie on its error page.
		expect(response?.status(), `${path} must render`).toBe(200);
		expect(await context.cookies(), `${path} must set no cookie`).toHaveLength(0);
	}
});

// Spec §10.3: cookie-free and cacheable are not the same property, and this is
// the first place in the portal where they come apart. The manage token never
// expires, so a shared cache holding this page would hand over a credential
// with no expiry and no revocation.
test('the token-bearing pages are not cacheable, and the subscribe form still is', async ({
	request
}) => {
	for (const path of ['/de/subscribe/confirm?token=x', '/de/subscribe/manage?token=x']) {
		const response = await request.get(path);
		expect(response.headers()['cache-control'], `${path} must be no-store`).toContain('no-store');
		expect(response.headers()['referrer-policy'], `${path} must send no referrer`).toBe(
			'no-referrer'
		);
	}

	// The negative half, and the reason it is here: without it the fix for the
	// above is "make the whole subtree no-store", which quietly costs the portal
	// its cacheability — a property this product is partly about.
	const form = await request.get('/de/subscribe');
	expect(form.headers()['cache-control']).toContain('s-maxage=60');
});

// The framework's cross-site form check is off (vite.config.ts) so that an
// OAuth client can post to the token endpoint from a terminal; `handle` applies
// the rule in its place. These are what say the replacement is in the build
// that ships: a unit test of the rule cannot see whether the hook calls it.
const FORBIDDEN = 'Cross-site POST form submissions are forbidden';

for (const [name, path] of [
	['a public form action', '/en/request?/request'],
	['an admin action', '/en/admin/agents?/revoke']
] as const) {
	test(`a cross-site form POST to ${name} is refused`, async ({ request, baseURL }) => {
		const form = { name: 'Forged', grantId: '00000000-0000-4000-8000-000000000000' };

		const foreign = await request.post(path, {
			headers: { origin: 'https://evil.example' },
			form
		});
		expect(foreign.status()).toBe(403);
		expect(await foreign.text()).toBe(FORBIDDEN);

		// What `curl` and a sandboxed frame send: no Origin, and the string "null".
		const none = await request.post(path, { form });
		expect(none.status()).toBe(403);
		expect(await none.text()).toBe(FORBIDDEN);

		const opaque = await request.post(path, { headers: { origin: 'null' }, form });
		expect(opaque.status()).toBe(403);
		expect(await opaque.text()).toBe(FORBIDDEN);

		// The same form from the app's own origin reaches the route, whatever the
		// route then makes of it: the refusals above are the check's, not a
		// route that answers 403 to everything.
		const own = await request.post(path, {
			headers: { origin: new URL(baseURL!).origin },
			form
		});
		expect(await own.text()).not.toBe(FORBIDDEN);
	});
}

test('the token and revocation endpoints take a form with no Origin', async ({ request }) => {
	// RFC 6749 §4.1.3 has the client post a form, and a client in a terminal
	// sends no Origin. The answers are the handlers' own.
	const token = await request.post('/oauth/token', {
		form: { grant_type: 'authorization_code' }
	});
	expect(token.status()).toBe(400);
	expect(token.headers()['content-type']).toContain('application/json');
	expect((await token.json()).error).toBe('invalid_request');

	const revoke = await request.post('/oauth/revoke', {
		form: { token: 'tca_not-a-token-anyone-holds' }
	});
	expect(revoke.status()).toBe(200);
});

// The agent surface answers any origin, without credentials, and nothing a
// cookie authenticates does: driven over HTTP, because only the real router
// matches the route the policy is keyed on.
test('the agent surface answers a cross-origin client, and nothing else does', async ({
	request
}) => {
	const origin = 'https://agent-ui.example';
	const preflight = (path: string) =>
		request.fetch(path, {
			method: 'OPTIONS',
			headers: {
				origin,
				'access-control-request-method': 'POST',
				'access-control-request-headers': 'authorization, content-type, mcp-protocol-version'
			},
			maxRedirects: 0
		});

	const mcp = await preflight('/mcp');
	expect(mcp.status()).toBe(204);
	expect(mcp.headers()['access-control-allow-origin']).toBe('*');
	expect(mcp.headers()['access-control-allow-headers']).toContain('mcp-protocol-version');
	expect(mcp.headers()['access-control-allow-credentials']).toBeUndefined();

	// A browser's JSON call from another origin passes the cross-site check and
	// can read the challenge it is answered with.
	const call = await request.post('/mcp', {
		headers: { origin, 'content-type': 'application/json' },
		data: {}
	});
	expect(call.status()).toBe(401);
	expect(call.headers()['access-control-allow-origin']).toBe('*');
	expect(call.headers()['access-control-expose-headers']).toContain('www-authenticate');

	const metadata = await request.get('/.well-known/oauth-authorization-server', {
		headers: { origin }
	});
	expect(metadata.status()).toBe(200);
	expect(metadata.headers()['access-control-allow-origin']).toBe('*');

	for (const path of ['/de', '/de/admin', '/oauth/authorize', '/de/admin/oauth/consent']) {
		const page = await request.get(path, { headers: { origin }, maxRedirects: 0 });
		expect(page.status(), path).toBeLessThan(500);
		expect(page.headers()['access-control-allow-origin'], path).toBeUndefined();
		const asked = await preflight(path);
		expect(asked.headers()['access-control-allow-origin'], path).toBeUndefined();
	}
});

test('the metadata advertises jwt-bearer', async ({ request }) => {
	const metadata = await request.get('/.well-known/oauth-authorization-server');
	const body = (await metadata.json()) as { grant_types_supported: string[] };
	expect(body.grant_types_supported).toContain(JWT_BEARER);
});

test('an assertion from an untrusted issuer reaches the grant and is invalid_grant', async ({
	request
}) => {
	// Unsigned on purpose: the issuer check refuses it before any key is
	// fetched, so this needs no network access.
	const segment = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
	const assertion = [
		segment({ alg: 'ES256', typ: 'oauth-id-jag+jwt' }),
		segment({ iss: 'https://identity.anthropic.com/issuers/other' }),
		'c2lnbmF0dXJl'
	].join('.');
	const response = await request.post('/oauth/token', {
		form: {
			grant_type: JWT_BEARER,
			client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
			assertion
		}
	});
	expect(response.status()).toBe(400);
	expect(response.headers()['cache-control']).toBe('no-store');
	expect(await response.json()).toMatchObject({ error: 'invalid_grant' });
});

test('an answer the framework writes under the JSON API is never stored', async ({ request }) => {
	// The route has no PATCH, so this 405 is the framework's and carries no
	// directive of its own; the hook's floor is what makes it `no-store`.
	const response = await request.patch('/api/v2/controls', {
		headers: { 'content-type': 'application/json' },
		data: {}
	});
	expect(response.status()).toBe(405);
	expect(response.headers()['cache-control']).toBe('no-store');
});

test('a form action in the console never runs without a staff session', async ({
	request,
	baseURL
}) => {
	// A form action runs before any load, so the console layout's redirect has
	// never stood between an anonymous POST and an action. The Origin header is
	// what a hand-written request sends to get past the cross-site form check.
	const pattern = `*.unauthenticated-${Date.now()}.example`;
	const post = (headers: Record<string, string>) =>
		request.post('/de/admin/rules/new', {
			headers: { origin: baseURL!, ...headers },
			form: { pattern, action: 'auto_approve', tiers: 'request', priority: '1', note: '' },
			maxRedirects: 0
		});

	// Asserted as the refusal arriving, and only then as the rule's absence.
	const native = await post({ accept: 'text/html' });
	expect(native.status()).toBe(303);
	expect(native.headers().location).toBe('/auth/login');

	// The same refusal in the shape an enhanced form reads.
	const enhanced = await post({ 'x-sveltekit-action': 'true', accept: 'application/json' });
	expect(await enhanced.json()).toMatchObject({ type: 'redirect', location: '/auth/login' });

	expect(await db.select().from(accessRule).where(eq(accessRule.pattern, pattern))).toHaveLength(0);
});

// The console layout's redirect guards a page only when its load runs, and the
// page data endpoint runs only the loads the client marks as changed. Whatever
// the mask says, a request without a staff session gets no console data.
test('console page data is never served without a staff session, whatever the invalidation mask', async ({
	page,
	request
}) => {
	const pages = [
		'requesters',
		'requests',
		'grants',
		'documents',
		'faq',
		'controls',
		'updates',
		'subprocessors',
		'agreements',
		'rules',
		'groups',
		'settings/access',
		'settings/branding'
	];
	const masks = ['01', '001', '0001'];

	// The positive control: with a session the same URL is page data, so the
	// anonymous answers below are refusals of a real data endpoint.
	await signInAsAdmin(page);
	const control = await page.request.get(
		'/en/admin/requesters/__data.json?x-sveltekit-invalidated=001'
	);
	expect(control.status()).toBe(200);
	expect(await control.text()).toContain('"type":"data"');

	for (const name of pages) {
		for (const mask of masks) {
			const url = `/en/admin/${name}/__data.json?x-sveltekit-invalidated=${mask}`;
			const response = await request.get(url, { maxRedirects: 0 });
			const body = await response.text();
			expect.soft(response.status(), `${url} must answer`).toBeLessThan(500);
			expect.soft(body.includes('"type":"data"'), `${url} served data anonymously`).toBe(false);
		}
	}
});

// The cookie-free half of the portal's promise, for the visitor who still
// carries a staff cookie whose session has ended: the browser sends a
// `__Host-` cookie on every path, so the first portal page after a lapse is a
// public, shared-cacheable response. A Set-Cookie on it is what a cache that
// stores such responses would replay to every other visitor.
test('a public page answers a stale session cookie without setting one', async ({ request }) => {
	for (const path of ['/de', '/de/documents', '/sitemap.xml', '/branding.css']) {
		const response = await request.get(path, {
			headers: { cookie: `${SESSION_COOKIE}=stale-${crypto.randomUUID()}` },
			maxRedirects: 0
		});
		expect.soft(response.status(), `${path} must render`).toBe(200);
		expect.soft(response.headers()['set-cookie'], `${path} must set no cookie`).toBeUndefined();
	}
});

// Console pages carry requester names, addresses and justifications. A 200
// with no directive is one a shared cache may keep by heuristic (RFC 9111
// §4.2.2), as the hook already says of 404s; the page data under the same
// layout is no-store, and the HTML it renders must be too.
test('a console page is never storable by a shared cache', async ({ page }) => {
	await signInAsAdmin(page);
	for (const path of [
		'/en/admin',
		'/en/admin/requests',
		'/en/admin/grants',
		'/en/admin/requesters',
		'/en/admin/settings/access'
	]) {
		const response = await page.request.get(path, { maxRedirects: 0 });
		expect.soft(response.status(), `${path} must render`).toBe(200);
		expect
			.soft(response.headers()['cache-control'] ?? '', `${path} cache-control`)
			.toMatch(/no-store|private/);
	}
});

// The hook's floor covers what the framework writes under /api/v2; the agent
// surface is /mcp as well, and a preflight is answered before the floor runs.
test("every answer on the agent surface is no-store, the framework's and the preflight included", async ({
	request
}) => {
	const answers = [
		['PUT /mcp', () => request.put('/mcp', { data: {} })],
		['PATCH /mcp', () => request.patch('/mcp', { data: {} })],
		['PUT /%6Dcp', () => request.put('/%6Dcp', { data: {} })],
		...['/mcp', '/api/v2/documents'].map(
			(path) =>
				[
					`OPTIONS ${path}`,
					() =>
						request.fetch(path, {
							method: 'OPTIONS',
							headers: {
								origin: 'https://agent-ui.example',
								'access-control-request-method': 'POST',
								'access-control-request-headers': 'authorization, content-type'
							}
						})
				] as const
		)
	] as const;
	for (const [name, send] of answers) {
		const response = await send();
		expect.soft(response.status(), `${name} must arrive`).toBeLessThan(500);
		expect
			.soft(response.headers()['cache-control'] ?? '', `${name} cache-control`)
			.toContain('no-store');
	}
});

// One anonymous request must not hold the process. A body of value-less
// fields costs the runtime's urlencoded parser time quadratic in their number,
// and the token endpoint parses before it checks anything; about a megabyte is
// seconds of a blocked event loop today, and a few hundred bytes is all a token
// request needs. Bounded on purpose: the size here stalls a shared server for
// seconds at most, never minutes.
test('one anonymous form body does not stall the server for anyone else', async ({ request }) => {
	const body = 'grant_type=x&' + 'a&'.repeat(512 * 1024);
	const healthy = await request.get('/healthz');
	expect(healthy.status()).toBe(200);

	const started = Date.now();
	const token = request.post('/oauth/token', {
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		data: body,
		timeout: 60_000
	});
	// Once the body is on its way, a second visitor's request.
	await new Promise((resolve) => setTimeout(resolve, 250));
	const probeStarted = Date.now();
	const probe = await request.get('/healthz', { timeout: 60_000 });
	const probeMs = Date.now() - probeStarted;
	const answered = await token;
	const tokenMs = Date.now() - started;

	expect(probe.status()).toBe(200);
	expect(answered.status()).toBeGreaterThanOrEqual(400);
	expect({ probeMs: probeMs < 1_000 ? 'under 1s' : `${probeMs} ms` }).toEqual({
		probeMs: 'under 1s'
	});
	expect({ tokenMs: tokenMs < 1_000 ? 'under 1s' : `${tokenMs} ms` }).toEqual({
		tokenMs: 'under 1s'
	});
});
