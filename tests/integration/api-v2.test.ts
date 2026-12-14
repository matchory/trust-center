import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { and, eq, inArray } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The JSON API (operations spec §Transports): `POST /api/v2/<operation>`,
 * driven through the route handler itself with real tokens. It shares the
 * runner with MCP and the console, so these tests are about what the
 * transport adds: the token's resource, statuses, the body, the limit.
 */
const BASE = 'https://trust.example.com';
const RATE_LIMIT = 30;

beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: BASE,
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		MCP_ENABLED: 'true',
		API_ENABLED: 'true',
		MCP_RATE_LIMIT_PER_MINUTE: String(RATE_LIMIT),
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'api-v2-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { createControlGroup } = await import('../../src/lib/server/content/controls');
	const { createGrant } = await import('../../src/lib/server/oauth/grants');
	const { issueCode, exchangeCode } = await import('../../src/lib/server/oauth/tokens');
	return { db: getDb(), schema, createControlGroup, createGrant, issueCode, exchangeCode };
}

const staff: string[] = [];
const grants: string[] = [];
const controls: string[] = [];
const documents: string[] = [];
const categories: string[] = [];
let clientRowId: string;
const clientIdUrl = `https://api2-${randomUUID().slice(0, 8)}.example/client.json`;
const REDIRECT = 'http://127.0.0.1:1/callback';
let groupId: string;

beforeAll(async () => {
	const { db, schema, createControlGroup } = await modules();
	const [row] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl,
			host: 'agent.example',
			metadata: { client_id: clientIdUrl, redirect_uris: [REDIRECT] },
			fetchedAt: new Date(),
			cacheUntil: new Date(Date.now() + 3_600_000)
		})
		.returning();
	clientRowId = row!.id;
	groupId = await createControlGroup(db, { slug: `api2-${randomUUID().slice(0, 8)}` });

	// An admin-only operation, so an approver's call to it is a refusal.
	const { defineOperation } = await import('../../src/lib/server/ops/define');
	const { registerOperation } = await import('../../src/lib/server/ops/registry');
	registerOperation(
		defineOperation({
			name: 'test_api.admin_only',
			title: 'Run admin only operation',
			summary: 'Admins only.',
			role: 'admin',
			agent: 'allowed',
			input: z.object({}),
			output: z.object({}),
			run: async () => ({})
		})
	);
});

afterAll(async () => {
	const { db, schema } = await modules();
	if (controls.length > 0) {
		await db.delete(schema.control).where(inArray(schema.control.id, controls));
	}
	await db.delete(schema.controlGroup).where(eq(schema.controlGroup.id, groupId));
	if (documents.length > 0) {
		await db.delete(schema.document).where(inArray(schema.document.id, documents));
	}
	if (categories.length > 0) {
		await db.delete(schema.documentCategory).where(inArray(schema.documentCategory.id, categories));
	}
	if (grants.length > 0) {
		await db.delete(schema.pendingAction).where(inArray(schema.pendingAction.grantId, grants));
		await db.delete(schema.oauthToken).where(inArray(schema.oauthToken.grantId, grants));
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, grants));
	}
	await db.delete(schema.oauthClient).where(eq(schema.oauthClient.id, clientRowId));
	if (staff.length > 0) {
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
	}
});

/** A connected agent for a fresh approver, holding a token for `resource`. */
async function connected(resource = `${BASE}/api/v2`) {
	const { db, schema, createGrant, issueCode, exchangeCode } = await modules();
	const staffId = await seedStaff(db);
	staff.push(staffId);
	await db
		.update(schema.staffUser)
		.set({ lastLoginAt: new Date() })
		.where(eq(schema.staffUser.id, staffId));
	const grantId = await createGrant(db, {
		staffId,
		clientId: clientRowId,
		clientHost: 'agent.example',
		resource,
		consentedRole: 'admin'
	});
	grants.push(grantId);
	const verifier = randomBytes(32).toString('base64url');
	const code = await issueCode(db, {
		grantId,
		codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
		redirectUri: REDIRECT
	});
	const tokens = await exchangeCode(db, {
		code,
		codeVerifier: verifier,
		redirectUri: REDIRECT,
		clientIdUrl
	});
	return { staffId, grantId, token: tokens.access_token };
}

/** The route, called as SvelteKit calls it. */
async function route(
	operation: string,
	init: {
		token?: string;
		body?: unknown;
		raw?: string;
		contentType?: string;
		method?: string;
		ua?: string;
	}
): Promise<{ status: number; headers: Headers; body: unknown }> {
	const { POST, GET } = await import('../../src/routes/api/v2/[operation]/+server');
	const headers: Record<string, string> = {
		'content-type': init.contentType ?? 'application/json'
	};
	if (init.token) headers.authorization = `Bearer ${init.token}`;
	if (init.ua) headers['user-agent'] = init.ua;
	const method = init.method ?? 'POST';
	const request = new Request(`${BASE}/api/v2/${operation}`, {
		method,
		headers,
		...(method === 'POST' && {
			body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body))
		})
	});
	const event = {
		url: new URL(request.url),
		request,
		params: { operation },
		locals: {} as App.Locals,
		getClientAddress: () => '203.0.113.9'
	} as unknown as RequestEvent as never;
	const response = await (method === 'POST' ? POST(event) : GET(event));
	const text = await response.text();
	return {
		status: response.status,
		headers: response.headers,
		body: text ? JSON.parse(text) : null
	};
}

async function createControl(token: string) {
	const { status, body } = await route('controls.create', {
		token,
		body: { slug: `api2-${randomUUID().slice(0, 8)}`, groupId, status: 'planned' }
	});
	expect(status).toBe(200);
	const created = body as { id: string; slug: string; updatedAt: string };
	controls.push(created.id);
	return created;
}

describe('/api/v2', () => {
	it('401 with WWW-Authenticate naming its own resource metadata when no token', async () => {
		const { status, headers } = await route('controls.list', { body: {} });
		expect(status).toBe(401);
		expect(headers.get('www-authenticate')).toBe(
			`Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/v2"`
		);
		expect(headers.get('cache-control')).toBe('no-store');
	});

	// A token is for the resource it was granted for: one an agent holds for
	// MCP opens nothing here.
	it('a token for /mcp is refused as invalid_token', async () => {
		const { token } = await connected(`${BASE}/mcp`);
		const { status, headers } = await route('controls.list', { token, body: {} });
		expect(status).toBe(401);
		expect(headers.get('www-authenticate')).toMatch(/error="invalid_token"/);
	});

	it('an update writes an audit event naming the person and the client host', async () => {
		const { db, schema } = await modules();
		const agent = await connected();
		const created = await createControl(agent.token);

		const { status, headers } = await route('controls.update', {
			token: agent.token,
			body: {
				id: created.id,
				expectedUpdatedAt: created.updatedAt,
				slug: created.slug,
				groupId,
				status: 'implemented',
				position: 1,
				published: false,
				evidence: []
			}
		});
		expect(status).toBe(200);
		expect(headers.get('cache-control')).toBe('no-store');

		const [event] = await db
			.select()
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'control.updated'),
					eq(schema.auditEvent.subjectId, created.id)
				)
			);
		expect(event).toMatchObject({
			actorId: agent.staffId,
			actorGrantId: agent.grantId,
			actorClientHost: 'agent.example',
			ip: '203.0.113.9'
		});
	});

	it('a stale expectedUpdatedAt is a 409 conflict', async () => {
		const agent = await connected();
		const created = await createControl(agent.token);
		const { status, body } = await route('controls.update', {
			token: agent.token,
			body: {
				id: created.id,
				expectedUpdatedAt: new Date(Date.parse(created.updatedAt) - 60_000).toISOString(),
				slug: created.slug,
				groupId,
				status: 'implemented',
				position: 0,
				published: false,
				evidence: []
			}
		});
		expect(status).toBe(409);
		expect(body).toMatchObject({ code: 'conflict' });
	});

	it('a publish is a 202 with confirmation_required and the pending action id', async () => {
		const agent = await connected();
		const created = await createControl(agent.token);
		const { status, body } = await route('controls.update', {
			token: agent.token,
			body: {
				id: created.id,
				expectedUpdatedAt: created.updatedAt,
				slug: created.slug,
				groupId,
				status: 'planned',
				position: 0,
				published: true,
				evidence: []
			}
		});
		expect(status).toBe(202);
		expect(body).toMatchObject({
			code: 'confirmation_required',
			pendingActionId: expect.any(String)
		});
	});

	it('input that does not parse is a 400 naming the field', async () => {
		const { token } = await connected();
		const { status, body } = await route('controls.get', { token, body: { id: 'not-a-uuid' } });
		expect(status).toBe(400);
		expect(body).toMatchObject({ code: 'invalid', field: 'id' });
	});

	it('a forbidden call is a 403, audited as api_v2.call_refused', async () => {
		const { db, schema } = await modules();
		const agent = await connected();
		const { status, body } = await route('test_api.admin_only', { token: agent.token, body: {} });
		expect(status).toBe(403);
		expect(body).toMatchObject({ code: 'forbidden' });

		const [event] = await db
			.select()
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'api_v2.call_refused'),
					eq(schema.auditEvent.subjectId, agent.grantId)
				)
			);
		expect(event).toMatchObject({
			actorId: agent.staffId,
			actorClientHost: 'agent.example',
			meta: { operation: 'test_api.admin_only' }
		});
	});

	// The approver connected it; promoted since, they have not consented to more.
	it('a promotion after consent leaves an admin-only call a 403', async () => {
		const { db, schema } = await modules();
		const agent = await connected();
		await db
			.update(schema.staffUser)
			.set({ role: 'admin' })
			.where(eq(schema.staffUser.id, agent.staffId));
		await db
			.update(schema.oauthGrant)
			.set({ consentedRole: 'approver' })
			.where(eq(schema.oauthGrant.id, agent.grantId));

		const { status, body } = await route('test_api.admin_only', { token: agent.token, body: {} });

		expect(status).toBe(403);
		expect(body).toMatchObject({ code: 'forbidden' });
	});

	it('a disabled person’s token is a 401', async () => {
		const { db, schema } = await modules();
		const agent = await connected();
		await db
			.update(schema.staffUser)
			.set({ disabledAt: new Date() })
			.where(eq(schema.staffUser.id, agent.staffId));
		expect((await route('controls.list', { token: agent.token, body: {} })).status).toBe(401);
	});

	it('an unknown operation is a 404', async () => {
		const { token } = await connected();
		const { status, body } = await route('nothing.here', { token, body: {} });
		expect(status).toBe(404);
		expect(body).toMatchObject({ code: 'not_found' });
	});

	it('a body that is not JSON is a 400, and not application/json a 415', async () => {
		const { token } = await connected();
		expect((await route('controls.list', { token, raw: '{' })).status).toBe(400);
		expect(
			(await route('controls.list', { token, raw: 'a=1', contentType: 'text/plain' })).status
		).toBe(415);
	});

	it('GET is 405', async () => {
		const { token } = await connected();
		const { status, headers } = await route('controls.list', { token, method: 'GET' });
		expect(status).toBe(405);
		expect(headers.get('allow')).toBe('POST');
	});

	it('accepts an upload larger than MCP’s transport default', async () => {
		const { db, schema } = await modules();
		const { token } = await connected();
		const [category] = await db
			.insert(schema.documentCategory)
			.values({ slug: `api2-cat-${randomUUID().slice(0, 8)}` })
			.returning({ id: schema.documentCategory.id });
		categories.push(category!.id);
		const created = await route('documents.create', {
			token,
			body: { slug: `api2-${randomUUID().slice(0, 8)}`, categoryId: category!.id, tier: 'request' }
		});
		expect(created.status).toBe(200);
		const documentId = (created.body as { id: string }).id;
		documents.push(documentId);

		const doc = await PDFDocument.create();
		doc.addPage();
		const head = await doc.save();
		const bytes = new Uint8Array(5 * 1024 * 1024);
		bytes.set(head);

		const { status, body } = await route('documents.upload_file', {
			token,
			body: {
				documentId,
				locale: 'de',
				filename: 'large.pdf',
				contentBase64: Buffer.from(bytes).toString('base64'),
				validFrom: null,
				validUntil: null
			}
		});
		expect(status).toBe(200);
		expect(body).toMatchObject({ version: 1, sizeBytes: bytes.length, pageCount: 1 });
	});

	it('requests over MCP_RATE_LIMIT_PER_MINUTE get 429', async () => {
		const { token } = await connected();
		const call = () => route('controls.list', { token, body: {} });
		for (let i = 0; i < RATE_LIMIT; i++) expect((await call()).status).not.toBe(429);
		const limited = await call();
		expect(limited.status).toBe(429);
		expect(limited.headers.get('retry-after')).toBe('60');
	});
});

describe('/api/v2/openapi.json', () => {
	it('describes every operation an agent may call, and nothing else', async () => {
		const { GET } = await import('../../src/routes/api/v2/openapi.json/+server');
		const { listOperations } = await import('../../src/lib/server/ops/index');
		const response = await GET({} as never);
		const document = (await response.json()) as {
			openapi: string;
			servers: { url: string }[];
			paths: Record<string, { post: { 'x-required-role': string } }>;
		};

		expect(document.openapi).toBe('3.1.0');
		expect(document.servers).toEqual([{ url: `${BASE}/api/v2` }]);
		const expected = listOperations()
			.filter((op) => op.agent !== 'never')
			.map((op) => `/${op.name}`)
			.sort();
		expect(Object.keys(document.paths).sort()).toEqual(expected);
		expect(document.paths['/test_api.admin_only']!.post['x-required-role']).toBe('admin');
	});

	it("states each operation's title as its summary and its sentence as the description", async () => {
		const { openApiDocument } = await import('../../src/lib/server/ops/openapi');
		const { getOperation, listOperations } = await import('../../src/lib/server/ops/index');
		const document = openApiDocument(BASE, listOperations()) as unknown as {
			paths: Record<string, { post: { summary: string; description: string } }>;
		};
		const paths = Object.entries(document.paths);
		expect(paths.length).toBeGreaterThan(0);
		for (const [path, { post }] of paths) {
			const op = getOperation(path.slice(1))!;
			expect(post.summary, path).toBe(op.title);
			expect(post.description, path).toBe(op.summary);
		}
	});

	// What the document says must be what the route does: each answer a POST
	// to an operation can get, an empty body where the route reads one as `{}`,
	// and how to connect.
	it('states the answers, the body and the connection as the route has them', async () => {
		const { openApiDocument } = await import('../../src/lib/server/ops/openapi');
		const { getOperation, listOperations } = await import('../../src/lib/server/ops/index');
		const document = openApiDocument(BASE, listOperations()) as unknown as {
			paths: Record<
				string,
				{ post: { requestBody: { required: boolean }; responses: Record<string, unknown> } }
			>;
			components: { securitySchemes: { oauth: { description: string } } };
		};

		for (const [path, { post }] of Object.entries(document.paths)) {
			expect(Object.keys(post.responses).sort(), path).toEqual(
				['200', '202', '400', '401', '403', '404', '409', '413', '415', '429'].sort()
			);
			const op = getOperation(path.slice(1))!;
			expect(post.requestBody.required, path).toBe(!op.input.safeParse({}).success);
		}
		expect(document.paths['/test_api.admin_only']!.post.requestBody.required).toBe(false);
		expect(document.paths['/controls.create']!.post.requestBody.required).toBe(true);

		const { description } = document.components.securitySchemes.oauth;
		expect(description).toContain(`exactly one \`resource\`, \`${BASE}/api/v2\``);
		expect(description).toContain('Client ID Metadata Document');
	});

	// The route answers an empty body as `{}`; the document says it may be empty.
	it('an operation that takes nothing is called with an empty body', async () => {
		const { token } = await connected();
		const { status } = await route('controls.list', { token });
		expect(status).toBe(200);
	});
});

/**
 * A bearer token this server issued, refused (operations spec §Audit): worth
 * a record, as a refused code or refresh token is, and bounded as those are.
 * A string it never issued says nothing about any connection and records
 * nothing.
 */
describe('a refused bearer token', () => {
	async function refusals(ua: string) {
		const { db, schema } = await modules();
		return db
			.select()
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'oauth_grant.access_token_refused'),
					eq(schema.auditEvent.ua, ua)
				)
			);
	}
	async function revoke(grantId: string) {
		const { db, schema } = await modules();
		await db
			.update(schema.oauthGrant)
			.set({ revokedAt: new Date() })
			.where(eq(schema.oauthGrant.id, grantId));
	}
	async function expire(grantId: string) {
		const { db, schema } = await modules();
		await db
			.update(schema.oauthToken)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(and(eq(schema.oauthToken.grantId, grantId), eq(schema.oauthToken.kind, 'access')));
	}

	it('records nothing for an expired access token, which a client renews in ordinary use', async () => {
		const agent = await connected();
		await expire(agent.grantId);
		const ua = `refused-${randomUUID()}`;

		const { status } = await route('controls.list', { token: agent.token, body: {}, ua });

		expect(status).toBe(401);
		expect(await refusals(ua)).toEqual([]);
	});

	it.each([
		[
			'grant_revoked',
			async (agent: { grantId: string }) => {
				const { db, schema } = await modules();
				await db
					.update(schema.oauthGrant)
					.set({ revokedAt: new Date() })
					.where(eq(schema.oauthGrant.id, agent.grantId));
			}
		],
		[
			'person_disabled',
			async (agent: { staffId: string }) => {
				const { db, schema } = await modules();
				await db
					.update(schema.staffUser)
					.set({ disabledAt: new Date() })
					.where(eq(schema.staffUser.id, agent.staffId));
			}
		]
	] as const)('is recorded with the reason %s', async (reason, spoil) => {
		const agent = await connected();
		await spoil(agent);
		const ua = `refused-${randomUUID()}`;

		const { status } = await route('controls.list', { token: agent.token, body: {}, ua });

		expect(status).toBe(401);
		expect(await refusals(ua)).toMatchObject([
			{
				actorType: 'system',
				subjectType: 'oauth_grant',
				subjectId: agent.grantId,
				ip: '203.0.113.9',
				meta: { clientHost: 'agent.example', reason }
			}
		]);
	});

	it('is recorded with the reason wrong_resource for a token for /mcp', async () => {
		const agent = await connected(`${BASE}/mcp`);
		const ua = `refused-${randomUUID()}`;

		expect((await route('controls.list', { token: agent.token, body: {}, ua })).status).toBe(401);

		expect(await refusals(ua)).toMatchObject([
			{ subjectId: agent.grantId, meta: { clientHost: 'agent.example', reason: 'wrong_resource' } }
		]);
	});

	it('records nothing for a string this server never issued', async () => {
		const agent = await connected();
		await revoke(agent.grantId);
		const ua = `refused-${randomUUID()}`;

		expect((await route('controls.list', { token: 'tca_forged', body: {}, ua })).status).toBe(401);
		expect((await route('controls.list', { token: agent.token, body: {}, ua })).status).toBe(401);

		// The forged one came first; only the issued one is in the log.
		expect(await refusals(ua)).toMatchObject([{ subjectId: agent.grantId }]);
	});

	it('records at most five an hour for one connection', async () => {
		const agent = await connected();
		await revoke(agent.grantId);
		const ua = `refused-${randomUUID()}`;

		for (let i = 0; i < 7; i++) {
			expect((await route('controls.list', { token: agent.token, body: {}, ua })).status).toBe(401);
		}

		expect(await refusals(ua)).toHaveLength(5);
	});
});
