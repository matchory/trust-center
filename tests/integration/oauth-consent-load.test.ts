import { createHmac, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The consent page's own load, called as SvelteKit calls it: beside the admin
 * layout's, not after it. The layout's redirect to the sign-in therefore does
 * not stop this load from running, and what it runs is a DNS lookup, a fetch
 * and a write for whoever names a client_id.
 */
const BASE = 'https://trust.example.com';

// Counted rather than stubbed: the real function runs, and the file says
// whether the load reached it.
vi.mock('../../src/lib/server/oauth/clients', async (original) => {
	const actual = await original<typeof import('../../src/lib/server/oauth/clients')>();
	return { ...actual, resolveClient: vi.fn(actual.resolveClient) };
});

beforeAll(() => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: BASE,
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		MCP_ENABLED: 'true'
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { resolveClient } = await import('../../src/lib/server/oauth/clients');
	return { db: getDb(), schema, resolveClient: vi.mocked(resolveClient) };
}

const clientIdUrl = `https://agent-${randomUUID().slice(0, 8)}.example/oauth/client.json`;
const REDIRECT = 'http://127.0.0.1:53682/callback';
const query = new URLSearchParams({
	response_type: 'code',
	client_id: clientIdUrl,
	redirect_uri: REDIRECT,
	code_challenge: 'x'.repeat(43),
	code_challenge_method: 'S256',
	resource: `${BASE}/mcp`
}).toString();

beforeAll(async () => {
	const { db, schema } = await modules();
	await db.insert(schema.oauthClient).values({
		clientIdUrl,
		host: new URL(clientIdUrl).host,
		metadata: { client_id: clientIdUrl, client_name: 'An Agent', redirect_uris: [REDIRECT] },
		fetchedAt: new Date(),
		cacheUntil: new Date(Date.now() + 3_600_000)
	});
});

afterAll(async () => {
	const { db, schema } = await modules();
	await db.delete(schema.oauthClient).where(eq(schema.oauthClient.clientIdUrl, clientIdUrl));
});

beforeEach(async () => {
	(await modules()).resolveClient.mockClear();
});

async function load(search: string, staff: App.Locals['staff']) {
	const { load } = await import('../../src/routes/(admin)/admin/oauth/consent/+page.server');
	const url = new URL(`${BASE}/de/admin/oauth/consent?${search}`);
	try {
		return {
			data: await load({
				url,
				cookies: { get: () => 'a-session' },
				locals: { staff }
			} as never)
		};
	} catch (thrown) {
		return { thrown: thrown as { status: number; location?: string } };
	}
}

describe('the consent page load', () => {
	it('resolves the client for a signed-in person', async () => {
		const { resolveClient } = await modules();

		const { data } = await load(query, {
			id: randomUUID(),
			email: 'staff@fixture.example',
			name: 'Fixture Staff',
			role: 'admin'
		});

		// The client as its document declares it, and where approving sends the
		// person, in full: the redirect and the client's own address.
		expect(data).toMatchObject({
			clientHost: new URL(clientIdUrl).host,
			clientName: 'An Agent',
			homepage: null,
			clientIdUrl,
			redirectUri: REDIRECT,
			redirectHost: '127.0.0.1:53682',
			resource: 'mcp',
			role: 'admin'
		});
		expect(resolveClient).toHaveBeenCalledOnce();
	});

	it('sends a caller with no session to the sign-in, and resolves nothing for them', async () => {
		const { db, schema, resolveClient } = await modules();
		// Not cached, so resolving it would be a lookup, a fetch and a row.
		const stranger = `https://stranger-${randomUUID().slice(0, 8)}.example/client.json`;
		const search = query.replace(encodeURIComponent(clientIdUrl), encodeURIComponent(stranger));

		const { thrown } = await load(search, null);

		expect(thrown).toMatchObject({
			status: 303,
			location: `/auth/sso/login?returnTo=${encodeURIComponent(`/de/admin/oauth/consent?${search}`)}`
		});
		expect(resolveClient).not.toHaveBeenCalled();
		expect(
			await db.select().from(schema.oauthClient).where(eq(schema.oauthClient.clientIdUrl, stranger))
		).toHaveLength(0);
	});

	it('records a denial as the person’s, naming the client and nothing else', async () => {
		const { db, schema } = await modules();
		const { actions } = await import('../../src/routes/(admin)/admin/oauth/consent/+page.server');
		const staffId = randomUUID();
		const token = createHmac('sha256', 'a-session')
			.update(`oauth-consent:admin:${query}`)
			.digest('base64url');
		const url = new URL(`${BASE}/de/admin/oauth/consent?${query}&/deny`);

		const result = await actions.deny!({
			url,
			request: new Request(url, {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams({ request: query, token }).toString()
			}),
			cookies: { get: () => 'a-session' },
			locals: {
				staff: { id: staffId, email: 'staff@fixture.example', name: 'Fixture Staff', role: 'admin' }
			},
			getClientAddress: () => '203.0.113.9'
		} as never);

		expect((result as { location: string }).location).toContain('error=access_denied');
		const events = await db
			.select()
			.from(schema.auditEvent)
			.where(eq(schema.auditEvent.actorId, staffId));
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			action: 'oauth_grant.denied',
			actorType: 'staff',
			subjectId: null,
			ip: '203.0.113.9',
			meta: { clientHost: new URL(clientIdUrl).host, resource: `${BASE}/mcp` }
		});
	});

	// The grant records the role the form named; a form that named another is
	// not the consent this person is giving now.
	it('refuses a form shown before the person’s role changed', async () => {
		const { actions } = await import('../../src/routes/(admin)/admin/oauth/consent/+page.server');
		const token = createHmac('sha256', 'a-session')
			.update(`oauth-consent:admin:${query}`)
			.digest('base64url');
		const url = new URL(`${BASE}/de/admin/oauth/consent?${query}&/approve`);

		const thrown = await Promise.resolve(
			actions.approve!({
				url,
				request: new Request(url, {
					method: 'POST',
					headers: { 'content-type': 'application/x-www-form-urlencoded' },
					body: new URLSearchParams({ request: query, token }).toString()
				}),
				cookies: { get: () => 'a-session' },
				locals: {
					staff: {
						id: randomUUID(),
						email: 'staff@fixture.example',
						name: 'Fixture Staff',
						role: 'approver'
					}
				},
				getClientAddress: () => '203.0.113.9'
			} as never)
		).then(
			() => null,
			(cause: { status: number }) => cause
		);

		expect(thrown).toMatchObject({ status: 403 });
	});

	// An action runs before any load, the layout's included, and the form's
	// token is keyed by a cookie the caller chooses: without a session of its
	// own to check, the action resolves the client for anyone.
	it.each(['approve', 'deny'] as const)('refuses %s the same way', async (name) => {
		const { resolveClient } = await modules();
		const { actions } = await import('../../src/routes/(admin)/admin/oauth/consent/+page.server');
		const stranger = `https://stranger-${randomUUID().slice(0, 8)}.example/client.json`;
		const request = query.replace(encodeURIComponent(clientIdUrl), encodeURIComponent(stranger));
		const token = createHmac('sha256', 'a-session')
			.update(`oauth-consent:admin:${request}`)
			.digest('base64url');
		const url = new URL(`${BASE}/de/admin/oauth/consent?${request}&/${name}`);

		const thrown = await Promise.resolve(
			actions[name]!({
				url,
				request: new Request(url, {
					method: 'POST',
					headers: { 'content-type': 'application/x-www-form-urlencoded' },
					body: new URLSearchParams({ request, token }).toString()
				}),
				cookies: { get: () => 'a-session' },
				locals: { staff: null },
				getClientAddress: () => '203.0.113.9'
			} as never)
		).then(
			() => null,
			(cause: { status: number; location?: string }) => cause
		);

		expect(thrown).toMatchObject({ status: 303 });
		expect(thrown!.location).toMatch(/^\/auth\/sso\/login\?returnTo=/);
		expect(resolveClient).not.toHaveBeenCalled();
	});
});
