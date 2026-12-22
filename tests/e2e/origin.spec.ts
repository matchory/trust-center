import { expect, test } from './fixtures';

/**
 * This project's server is configured with BASE_URL=https://trust.example.test
 * while listening on http://localhost:4174. Every assertion here fails if any
 * of these values is derived from the request host instead of the configured
 * origin — which is exactly the bug b72f18c fixed and that no single-origin
 * test could have caught.
 */
const CONFIGURED = 'https://trust.example.test';

test('canonical URL comes from BASE_URL, not the request host', async ({ page }) => {
	await page.goto('/de');

	const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
	expect(canonical).toBe(`${CONFIGURED}/de`);
});

test('hreflang alternates come from BASE_URL', async ({ page }) => {
	await page.goto('/de');

	const alternates = await page
		.locator('link[rel="alternate"]')
		.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')));

	expect(alternates.length).toBeGreaterThan(0);
	for (const href of alternates) expect(href).toContain(CONFIGURED);
});

test('Open Graph URL comes from BASE_URL', async ({ page }) => {
	await page.goto('/de');

	const ogUrl = await page.locator('meta[property="og:url"]').getAttribute('content');
	expect(ogUrl).toContain(CONFIGURED);
});

test('the sitemap lists BASE_URL origins and never the listen address', async ({ request }) => {
	const body = await (await request.get('/sitemap.xml')).text();

	expect(body).toContain(`${CONFIGURED}/`);
	expect(body).not.toContain('localhost:4174');
});

test('robots.txt names the sitemap at BASE_URL', async ({ request }) => {
	const body = await (await request.get('/robots.txt')).text();

	expect(body).toContain(`${CONFIGURED}/sitemap.xml`);
});

test('with agents and SCIM off, no spelling of their paths reaches its route', async ({
	request
}) => {
	// This server leaves MCP_ENABLED and SCIM_ENABLED unset. The router decodes a percent-escape
	// before it matches, so a gate that reads the path as written lets `/%6Dcp`
	// through to the `/mcp` route. Driven over HTTP because only the real
	// router shows the difference.
	for (const [method, path] of [
		['POST', '/mcp'],
		['POST', '/%6Dcp'],
		['GET', '/.well-known/%6Fauth-authorization-server'],
		['GET', '/.well-known/oauth-protected-resource/%6Dcp'],
		['GET', '/auth/%6Fauth/authorize'],
		['POST', '/auth/oauth/%74oken'],
		['POST', '/auth/%6Fauth/revoke'],
		['GET', '/auth/scim/Users'],
		['GET', '/auth/%73cim/Users'],
		['GET', '/de/admin/%6Fauth/consent'],
		['GET', '/de/admin/%61gents'],
		['GET', '/api/%762/openapi.json'],
		['POST', '/api/%762/controls.list'],
		['GET', '/.well-known/oauth-protected-resource/api/%762']
	] as const) {
		const response = await request.fetch(path, {
			method,
			headers: { origin: 'http://localhost:4174' },
			maxRedirects: 0
		});
		expect(response.status(), `${method} ${path}`).toBe(404);
	}
});

test('with agents off, a preflight to an agent path is a 404 with no CORS header', async ({
	request
}) => {
	const response = await request.fetch('/mcp', {
		method: 'OPTIONS',
		headers: { origin: 'https://agent-ui.example', 'access-control-request-method': 'POST' }
	});
	expect(response.status()).toBe(404);
	expect(response.headers()['access-control-allow-origin']).toBeUndefined();
});

test('with agents off, a request in the 2026-07-28 shape is a 404', async ({ request }) => {
	// That era is served by a second handler inside the route; the gate is in
	// front of the route, so it must refuse this shape as it refuses the other.
	for (const path of ['/mcp', '/%6Dcp']) {
		const response = await request.fetch(path, {
			method: 'POST',
			headers: {
				authorization: 'Bearer tca_any',
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				'mcp-protocol-version': '2026-07-28',
				'mcp-method': 'server/discover'
			},
			data: {
				jsonrpc: '2.0',
				id: 1,
				method: 'server/discover',
				params: {
					_meta: {
						'io.modelcontextprotocol/protocolVersion': '2026-07-28',
						'io.modelcontextprotocol/clientInfo': { name: 'agent', version: '1.0.0' },
						'io.modelcontextprotocol/clientCapabilities': {}
					}
				}
			},
			maxRedirects: 0
		});
		expect(response.status(), path).toBe(404);
	}
});

test('with agents off, the Agents page is the console 404 for a person and bare for anyone else', async ({
	request
}) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { createDb } = await import('../../src/lib/server/db');
	const { createStaffSession, SESSION_COOKIE, upsertStaffUser } =
		await import('../../src/lib/server/auth/session');
	const { staffSession, staffUser } = await import('../../src/lib/server/db/schema');
	const { eq } = await import('drizzle-orm');
	const { randomUUID } = await import('node:crypto');

	const { db, close } = createDb(databaseUrl);
	const sub = `agents-off-${randomUUID()}`;
	const user = await upsertStaffUser(db, {
		oidcSub: sub,
		email: `${sub}@example.test`,
		name: 'Agents off',
		role: 'admin'
	});
	try {
		const { token } = await createStaffSession(db, { staffUserId: user.id, ttlHours: 1 });
		const cookie = `${SESSION_COOKIE}=${token}`;

		// Signed in, a read is answered by the page's own 404 inside the console,
		// not by the bare English text every other agent path gives.
		const page = await request.get('/de/admin/agents', { headers: { cookie }, maxRedirects: 0 });
		expect(page.status()).toBe(404);
		const html = await page.text();
		expect(html).toContain('data-testid="admin-error"');
		expect(html).toContain('data-testid="admin-error-back"');

		// A write is refused before the route, session or not.
		const write = await request.post('/de/admin/agents?/revoke', {
			headers: { cookie, origin: 'http://localhost:4174' },
			form: { grantId: randomUUID() },
			maxRedirects: 0
		});
		expect(write.status()).toBe(404);
		expect(await write.text()).toBe('Not found');

		// Without a session, the same read is the bare 404, before any redirect.
		const anonymous = await request.get('/de/admin/agents', { maxRedirects: 0 });
		expect(anonymous.status()).toBe(404);
		expect(await anonymous.text()).toBe('Not found');
	} finally {
		await db.delete(staffSession).where(eq(staffSession.staffUserId, user.id));
		await db.delete(staffUser).where(eq(staffUser.id, user.id));
		await close();
	}
});
