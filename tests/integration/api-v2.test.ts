import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The REST API at `/api/v2`, driven through the route handler itself with real
 * tokens. It shares the runner with MCP and the console, so these tests are
 * about what the transport adds: the token's resource, paths and methods,
 * statuses and problems, the version in `ETag` and `If-Match`, the limit.
 */
const BASE = 'https://trust.example.com';
const RATE_LIMIT = 30;
const PROBLEM = 'tag:matchory.com,2026:trust-center/problem/';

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
		API_RATE_LIMIT_PER_MINUTE: String(RATE_LIMIT),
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
const gaps: string[] = [];
const posts: string[] = [];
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

	// An admin-only operation the OpenAPI document below describes. The REST
	// cases need none: a contributor's grant is refused the controls.
	const { defineOperation } = await import('../../src/lib/server/ops/define');
	const { registerOperation } = await import('../../src/lib/server/ops/registry');
	registerOperation(
		defineOperation({
			name: 'test_api.admin_only',
			title: 'Run admin only operation',
			summary: 'Admins only.',
			role: 'admin',
			scope: null,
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
	if (posts.length > 0) {
		await db.delete(schema.updatePost).where(inArray(schema.updatePost.id, posts));
	}
	if (gaps.length > 0) {
		await db.delete(schema.answerGap).where(inArray(schema.answerGap.id, gaps));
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
async function connected(
	resource = `${BASE}/api/v2`,
	consentedRole: 'admin' | 'approver' | 'contributor' = 'admin'
) {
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
		consentedRole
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

/**
 * The route, called as SvelteKit calls it: `path` is as written after
 * `/api/v2`. A method the route does not export goes to `handleRest` itself,
 * which is how a 405 of its own is reached past the framework's.
 */
async function rest(
	method: string,
	path: string,
	init: {
		token?: string;
		body?: unknown;
		form?: FormData;
		ifMatch?: string;
		ua?: string;
	} = {}
): Promise<{ status: number; headers: Headers; body: Record<string, unknown> | null }> {
	const routeModule = (await import('../../src/routes/api/v2/[...path]/+server')) as Record<
		string,
		unknown
	>;
	const { handleRest } = await import('../../src/lib/server/rest/handle');
	const handler = (routeModule[method] ?? handleRest) as (event: never) => Promise<Response>;

	const headers: Record<string, string> = {};
	if (init.token) headers.authorization = `Bearer ${init.token}`;
	if (init.ua) headers['user-agent'] = init.ua;
	if (init.ifMatch) headers['if-match'] = init.ifMatch;
	let body: BodyInit | undefined;
	if (init.form) body = init.form;
	else if (init.body !== undefined) {
		headers['content-type'] = 'application/json';
		body = JSON.stringify(init.body);
	}
	const request = new Request(`${BASE}/api/v2${path}`, { method, headers, body });
	const event = {
		url: new URL(request.url),
		request,
		params: { path: path.slice(1) },
		locals: {} as App.Locals,
		getClientAddress: () => '203.0.113.9'
	} as unknown as RequestEvent as never;
	const response = await handler(event);
	const text = await response.text();
	return {
		status: response.status,
		headers: response.headers,
		body: text ? JSON.parse(text) : null
	};
}

async function createControl(token: string) {
	const { status, body } = await rest('POST', '/controls', {
		token,
		body: { slug: `api2-${randomUUID().slice(0, 8)}`, groupId, status: 'planned' }
	});
	expect(status).toBe(200);
	const created = body as { id: string; slug: string; updatedAt: string };
	controls.push(created.id);
	return created;
}

/** A full replacement of a control, as `PUT /controls/{id}` takes it. */
const controlBody = (slug: string, change: Record<string, unknown> = {}) => ({
	slug,
	groupId,
	status: 'planned',
	published: false,
	evidence: [],
	...change
});

function expectProblem(
	response: { status: number; headers: Headers; body: unknown },
	status: number,
	kind: string
) {
	expect(response.status).toBe(status);
	expect(response.headers.get('content-type')).toBe('application/problem+json');
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.body).toMatchObject({ type: PROBLEM + kind, status });
}

describe('/api/v2', () => {
	it('401 with WWW-Authenticate naming its own resource metadata when no token', async () => {
		const response = await rest('GET', '/controls');
		expectProblem(response, 401, 'unauthorized');
		expect(response.headers.get('www-authenticate')).toBe(
			`Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/v2"`
		);
	});

	// A token is for the resource it was granted for: one an agent holds for
	// MCP opens nothing here.
	it('a token for /mcp is 401 invalid_token', async () => {
		const { token } = await connected(`${BASE}/mcp`);
		const response = await rest('GET', '/controls', { token });
		expectProblem(response, 401, 'unauthorized');
		expect(response.headers.get('www-authenticate')).toMatch(/error="invalid_token"/);
	});

	it('GET /controls lists; GET /controls/{id} carries an ETag', async () => {
		const { token } = await connected();
		const created = await createControl(token);

		const list = await rest('GET', '/controls', { token });
		expect(list.status).toBe(200);
		expect(list.headers.get('cache-control')).toBe('no-store');
		expect(list.headers.get('content-type')).toBe('application/json');
		expect(list.headers.get('etag')).toBeNull();
		expect((list.body as unknown as { id: string }[]).map((row) => row.id)).toContain(created.id);

		const one = await rest('GET', `/controls/${created.id}`, { token });
		expect(one.status).toBe(200);
		expect(one.body).toMatchObject({ id: created.id });
		expect(one.headers.get('etag')).toBe(`"${created.updatedAt}"`);
	});

	it('PUT with the GET’s ETag updates, audited with the person and client host, and answers a new ETag', async () => {
		const { db, schema } = await modules();
		const agent = await connected();
		const created = await createControl(agent.token);
		const read = await rest('GET', `/controls/${created.id}`, { token: agent.token });

		const response = await rest('PUT', `/controls/${created.id}`, {
			token: agent.token,
			ifMatch: read.headers.get('etag')!,
			body: controlBody(created.slug, { status: 'implemented' })
		});
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.body).toMatchObject({ status: 'implemented' });
		const etag = response.headers.get('etag');
		expect(etag).toBe(`"${(response.body as { updatedAt: string }).updatedAt}"`);
		expect(etag).not.toBe(read.headers.get('etag'));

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

	it('the new ETag works as the next If-Match', async () => {
		const { token } = await connected();
		const created = await createControl(token);
		const first = await rest('PUT', `/controls/${created.id}`, {
			token,
			ifMatch: `"${created.updatedAt}"`,
			body: controlBody(created.slug, { status: 'implemented' })
		});
		expect(first.status).toBe(200);

		const second = await rest('PUT', `/controls/${created.id}`, {
			token,
			ifMatch: first.headers.get('etag')!,
			body: controlBody(created.slug, { status: 'in_progress' })
		});
		expect(second.status).toBe(200);
		expect(second.body).toMatchObject({ status: 'in_progress' });
	});

	// The input schema no longer publishes the field, so the refusal is the runner's.
	it('PUT of an update naming the replaced subprocessorIds is 422 on that field', async () => {
		const { token } = await connected();
		const slug = `api2-${randomUUID().slice(0, 8)}`;
		const made = await rest('POST', '/updates', { token, body: { slug, kind: 'advisory' } });
		expect(made.status).toBe(200);
		const post = made.body as { id: string; updatedAt: string };
		posts.push(post.id);
		const response = await rest('PUT', `/updates/${post.id}`, {
			token,
			ifMatch: `"${post.updatedAt}"`,
			body: { slug, kind: 'advisory', publishedAt: null, subprocessorIds: [randomUUID()] }
		});
		expectProblem(response, 422, 'invalid');
		expect(response.body).toMatchObject({ code: 'invalid', field: 'subprocessorIds' });
	});

	it('PUT without If-Match is 428', async () => {
		const { token } = await connected();
		const created = await createControl(token);
		const response = await rest('PUT', `/controls/${created.id}`, {
			token,
			body: controlBody(created.slug)
		});
		expectProblem(response, 428, 'precondition-required');
	});

	it('PUT with an old ETag is 412 kind stale', async () => {
		const { token } = await connected();
		const created = await createControl(token);
		const old = new Date(Date.parse(created.updatedAt) - 60_000).toISOString();
		const response = await rest('PUT', `/controls/${created.id}`, {
			token,
			ifMatch: `"${old}"`,
			body: controlBody(created.slug)
		});
		expectProblem(response, 412, 'stale');
		expect(response.body).toMatchObject({ code: 'conflict', reason: 'stale' });
	});

	it('a taken slug is 409 kind conflict', async () => {
		const { token } = await connected();
		const first = await createControl(token);
		const second = await createControl(token);
		const response = await rest('PUT', `/controls/${second.id}`, {
			token,
			ifMatch: `"${second.updatedAt}"`,
			body: controlBody(first.slug)
		});
		expectProblem(response, 409, 'conflict');
		expect(response.body).toMatchObject({ code: 'conflict', field: 'slug' });
	});

	it('a publish is 202 with Location; GET on it answers waiting, and confirmed after the person confirms', async () => {
		const { db } = await modules();
		const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
		const agent = await connected();
		const created = await createControl(agent.token);

		const response = await rest('PUT', `/controls/${created.id}`, {
			token: agent.token,
			ifMatch: `"${created.updatedAt}"`,
			body: controlBody(created.slug, { published: true })
		});
		expect(response.status).toBe(202);
		expect(response.headers.get('cache-control')).toBe('no-store');
		const pendingActionId = (response.body as { pendingActionId: string }).pendingActionId;
		expect(response.body).toEqual({ status: 'waiting', pendingActionId: expect.any(String) });
		const location = response.headers.get('location');
		expect(location).toBe(`/api/v2/pending-actions/${pendingActionId}`);

		const path = location!.slice('/api/v2'.length);
		const waiting = await rest('GET', path, { token: agent.token });
		expect(waiting.status).toBe(200);
		expect(waiting.body).toMatchObject({
			id: pendingActionId,
			operation: 'controls.update',
			state: 'waiting'
		});

		const result = await confirmPendingAction(db, {
			id: pendingActionId,
			staffId: agent.staffId,
			via: 'console'
		});
		expect(result.outcome).toBe('confirmed');
		const confirmed = await rest('GET', path, { token: agent.token });
		expect(confirmed.body).toMatchObject({ state: 'confirmed' });
	});

	it('another grant’s GET on a pending action is 404', async () => {
		const agent = await connected();
		const created = await createControl(agent.token);
		const response = await rest('PUT', `/controls/${created.id}`, {
			token: agent.token,
			ifMatch: `"${created.updatedAt}"`,
			body: controlBody(created.slug, { published: true })
		});
		expect(response.status).toBe(202);

		const other = await connected();
		expectProblem(
			await rest('GET', response.headers.get('location')!.slice('/api/v2'.length), {
				token: other.token
			}),
			404,
			'not-found'
		);
	});

	it('input that does not parse is 422 naming the field', async () => {
		const { token } = await connected();
		const response = await rest('GET', '/controls/not-a-uuid', { token });
		expectProblem(response, 422, 'invalid');
		expect(response.body).toMatchObject({ code: 'invalid', field: 'id' });
	});

	it('a forbidden call is 403, audited as api_v2.call_refused', async () => {
		const { db, schema } = await modules();
		const agent = await connected(`${BASE}/api/v2`, 'contributor');
		const response = await rest('GET', '/controls', { token: agent.token });
		expectProblem(response, 403, 'forbidden');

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
			meta: { operation: 'controls.list', clientHost: 'agent.example' }
		});
	});

	it('a disabled person’s token is 401', async () => {
		const { db, schema } = await modules();
		const agent = await connected();
		await db
			.update(schema.staffUser)
			.set({ disabledAt: new Date() })
			.where(eq(schema.staffUser.id, agent.staffId));
		expectProblem(await rest('GET', '/controls', { token: agent.token }), 401, 'unauthorized');
	});

	it('an unknown path is 404 problem', async () => {
		const { token } = await connected();
		expectProblem(await rest('GET', '/nothing/here', { token }), 404, 'not-found');
		expectProblem(await rest('GET', '', { token }), 404, 'not-found');
		expectProblem(await rest('GET', '/', { token }), 404, 'not-found');
		// An escaped slash is part of its segment, never a separator; a broken
		// escape names nothing.
		expectProblem(await rest('GET', '/controls%2Fx', { token }), 404, 'not-found');
		expectProblem(await rest('GET', '/controls/%E0%A4%A', { token }), 404, 'not-found');
	});

	it('PATCH on a known path is 405 with Allow', async () => {
		const { token } = await connected();
		const created = await createControl(token);
		const response = await rest('PATCH', `/controls/${created.id}`, {
			token,
			body: controlBody(created.slug)
		});
		expectProblem(response, 405, 'method-not-allowed');
		expect(response.headers.get('allow')).toBe('GET, PUT, DELETE');
	});

	it('GET /answers/gaps lists gaps', async () => {
		const { token } = await connected();
		const reported = await rest('POST', '/answers/gaps', {
			token,
			body: { locale: 'de', question: `api2 gap ${randomUUID()}` }
		});
		expect(reported.status).toBe(200);
		const id = (reported.body as { id: string }).id;
		gaps.push(id);

		const listed = await rest('GET', '/answers/gaps', { token });
		expect(listed.status).toBe(200);
		expect(JSON.stringify(listed.body)).toContain(id);
	});

	async function uploadTarget(token: string) {
		const { db, schema } = await modules();
		const [category] = await db
			.insert(schema.documentCategory)
			.values({ slug: `api2-cat-${randomUUID().slice(0, 8)}` })
			.returning({ id: schema.documentCategory.id });
		categories.push(category!.id);
		const created = await rest('POST', '/documents', {
			token,
			body: { slug: `api2-${randomUUID().slice(0, 8)}`, categoryId: category!.id, tier: 'request' }
		});
		expect(created.status).toBe(200);
		const documentId = (created.body as { id: string }).id;
		documents.push(documentId);
		return documentId;
	}

	function uploadForm(bytes: Uint8Array, name: string) {
		const form = new FormData();
		form.set('file', new Blob([bytes as BlobPart]), name);
		form.set('locale', 'de');
		return form;
	}

	it('a multipart upload of a PDF larger than MCP’s transport default is accepted', async () => {
		const { token } = await connected();
		const documentId = await uploadTarget(token);

		const doc = await PDFDocument.create();
		doc.addPage();
		const head = await doc.save();
		const bytes = new Uint8Array(5 * 1024 * 1024);
		bytes.set(head);

		const { status, body } = await rest('POST', `/documents/${documentId}/files`, {
			token,
			form: uploadForm(bytes, 'large.pdf')
		});
		expect(status).toBe(200);
		expect(body).toMatchObject({ version: 1, sizeBytes: bytes.length, pageCount: 1 });
	});

	it('an upload that is not a PDF is 422 naming file', async () => {
		const { token } = await connected();
		const documentId = await uploadTarget(token);
		const response = await rest('POST', `/documents/${documentId}/files`, {
			token,
			form: uploadForm(new TextEncoder().encode('not a pdf'), 'note.pdf')
		});
		expectProblem(response, 422, 'invalid');
		expect(response.body).toMatchObject({ field: 'file' });
	});

	it('requests over API_RATE_LIMIT_PER_MINUTE get 429', async () => {
		const { db, schema } = await modules();
		const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
		const { grantId, token } = await connected();
		const call = () => rest('GET', '/controls', { token });
		for (let i = 0; i < RATE_LIMIT; i++) expect((await call()).status).not.toBe(429);

		// Half the window gone, so the wait left is distinct from the window.
		await db
			.update(schema.rateLimit)
			.set({ windowStart: sql`now() - interval '30 seconds'` })
			.where(eq(schema.rateLimit.key, rateLimitKey('api2:grant', grantId)));

		const limited = await call();
		expectProblem(limited, 429, 'rate-limited');
		const wait = Number(limited.headers.get('retry-after'));
		expect(wait).toBeGreaterThan(0);
		expect(wait).toBeLessThanOrEqual(30);
	});
});

/**
 * A service principal's token (S1b): no person behind it, so no staff lookup,
 * no pending action, and what it may do is its scopes, read fresh on every call.
 */
describe('a service principal', () => {
	const principals: string[] = [];

	afterAll(async () => {
		const { db, schema } = await modules();
		if (principals.length === 0) return;
		await db
			.delete(schema.servicePrincipalToken)
			.where(inArray(schema.servicePrincipalToken.principalId, principals));
		await db
			.delete(schema.servicePrincipalCredential)
			.where(inArray(schema.servicePrincipalCredential.principalId, principals));
		await db.delete(schema.servicePrincipal).where(inArray(schema.servicePrincipal.id, principals));
	});

	async function principalToken(scopes: ('content:read' | 'content:write' | 'content:publish')[]) {
		const { db } = await modules();
		const store = await import('../../src/lib/server/service-principals/store');
		const { issuePrincipalToken } = await import('../../src/lib/server/service-principals/tokens');
		const byStaffId = await seedStaff(db);
		staff.push(byStaffId);
		const { id } = await store.createPrincipal(db, {
			name: 'CRM sync',
			description: '',
			scopes,
			labelIds: [],
			byStaffId
		});
		principals.push(id);
		const added = await store.addSecretCredential(db, {
			principalId: id,
			expiresAt: null,
			byStaffId
		});
		if (typeof added !== 'object' || added === null) throw new Error('secret not added');
		const issued = await issuePrincipalToken(db, {
			principalId: id,
			credentialId: added.credentialId,
			scopes,
			resource: `${BASE}/api/v2`,
			now: new Date(),
			caller: { ip: '203.0.113.20', ua: 'test' }
		});
		return { id, byStaffId, token: issued.access_token };
	}

	it('reads with content:read', async () => {
		const { token } = await principalToken(['content:read']);
		expect((await rest('GET', '/controls', { token })).status).toBe(200);
	});

	it('403 naming the missing scope, in the body and in WWW-Authenticate, and audits it', async () => {
		const { db, schema } = await modules();
		const { id, token } = await principalToken(['content:read']);
		const ua = `scope-${randomUUID()}`;
		const response = await rest('POST', '/controls', {
			token,
			ua,
			body: { slug: `api2-${randomUUID().slice(0, 8)}`, groupId, status: 'planned' }
		});
		expectProblem(response, 403, 'forbidden');
		expect(response.body).toMatchObject({ code: 'forbidden', scope: 'content:write' });
		expect(response.headers.get('www-authenticate')).toBe(
			'Bearer error="insufficient_scope", scope="content:write"'
		);

		const [event] = await db
			.select()
			.from(schema.auditEvent)
			.where(
				and(eq(schema.auditEvent.action, 'api_v2.call_refused'), eq(schema.auditEvent.ua, ua))
			);
		expect(event).toMatchObject({
			actorType: 'service',
			actorId: id,
			subjectType: 'service_principal',
			subjectId: id,
			meta: { operation: 'controls.create', scope: 'content:write' }
		});
		expect(event!.actorCredentialId).not.toBeNull();
	});

	it('publishing with content:publish is 200, never 202', async () => {
		const { token } = await principalToken(['content:read', 'content:write', 'content:publish']);
		const created = await createControl(token);
		const response = await rest('PUT', `/controls/${created.id}`, {
			token,
			ifMatch: `"${created.updatedAt}"`,
			body: controlBody(created.slug, { published: true })
		});
		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({ published: true });
	});

	it('an old ETag is 412 even when the text it empties was added since', async () => {
		const { token } = await principalToken(['content:read', 'content:write']);
		const created = await createControl(token);
		const put = (ifMatch: string, title: string) =>
			rest('PUT', `/controls/${created.id}/translations`, {
				token,
				ifMatch,
				body: { translations: { en: { title } } }
			});
		const added = await put(`"${created.updatedAt}"`, 'MFA');
		expect(added.status).toBe(200);

		expectProblem(await put(`"${created.updatedAt}"`, ''), 412, 'stale');
		const emptied = await put(added.headers.get('etag')!, '');
		expectProblem(emptied, 422, 'invalid');
		expect(emptied.body).toMatchObject({ field: 'title', locale: 'en', reason: 'not_removable' });
	});

	it('403 without a scope on a pending action, which a principal has none of', async () => {
		const { token } = await principalToken(['content:read', 'content:write', 'content:publish']);
		const response = await rest('GET', `/pending-actions/${randomUUID()}`, { token });
		expectProblem(response, 403, 'forbidden');
		expect(response.headers.get('www-authenticate')).toBeNull();
		expect(response.body).not.toHaveProperty('scope');
	});

	it('401 on the next call once the principal is disabled', async () => {
		const { db } = await modules();
		const { setPrincipalDisabled } = await import('../../src/lib/server/service-principals/store');
		const { id, byStaffId, token } = await principalToken(['content:read']);
		expect((await rest('GET', '/controls', { token })).status).toBe(200);
		await setPrincipalDisabled(db, { id, disabled: true, byStaffId });
		const response = await rest('GET', '/controls', { token });
		expectProblem(response, 401, 'unauthorized');
		expect(response.headers.get('www-authenticate')).toMatch(/error="invalid_token"/);
	});

	it('403 on the next call once the scope is removed, before the token expires', async () => {
		const { db } = await modules();
		const { updatePrincipal } = await import('../../src/lib/server/service-principals/store');
		const { id, byStaffId, token } = await principalToken(['content:read']);
		expect((await rest('GET', '/controls', { token })).status).toBe(200);
		await updatePrincipal(db, {
			id,
			name: 'CRM sync',
			description: '',
			scopes: [],
			labelIds: [],
			byStaffId
		});
		const response = await rest('GET', '/controls', { token });
		expectProblem(response, 403, 'forbidden');
		expect(response.body).toMatchObject({ scope: 'content:read' });
	});

	it('429 past the allowance, in a bucket of its own', async () => {
		const { token } = await principalToken(['content:read']);
		let last = 200;
		for (let i = 0; i <= RATE_LIMIT; i++) last = (await rest('GET', '/controls', { token })).status;
		expect(last).toBe(429);
	});
});

describe('/api/v2/openapi.json', () => {
	// The document's content is held in tests/unit/rest-openapi.test.ts; here
	// only that the route serves it for the configured origin.
	it('serves the document built from the bindings', async () => {
		const { GET } = await import('../../src/routes/api/v2/openapi.json/+server');
		const { REST_BINDINGS } = await import('../../src/lib/server/rest/bindings');
		const { CLIENT_OPERATION_IDS } = await import('../../src/lib/server/rest/openapi');
		const response = await GET({} as never);
		const document = (await response.json()) as {
			openapi: string;
			servers: { url: string }[];
			paths: Record<string, Record<string, unknown>>;
		};

		expect(document.openapi).toBe('3.1.0');
		expect(document.servers).toEqual([{ url: `${BASE}/api/v2` }]);
		expect(Object.values(document.paths).flatMap((item) => Object.keys(item))).toHaveLength(
			REST_BINDINGS.length + CLIENT_OPERATION_IDS.length
		);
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

		const { status } = await rest('GET', '/controls', { token: agent.token, ua });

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

		const { status } = await rest('GET', '/controls', { token: agent.token, ua });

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

		expect((await rest('GET', '/controls', { token: agent.token, ua })).status).toBe(401);

		expect(await refusals(ua)).toMatchObject([
			{ subjectId: agent.grantId, meta: { clientHost: 'agent.example', reason: 'wrong_resource' } }
		]);
	});

	it('records nothing for a string this server never issued', async () => {
		const agent = await connected();
		await revoke(agent.grantId);
		const ua = `refused-${randomUUID()}`;

		expect((await rest('GET', '/controls', { token: 'tca_forged', ua })).status).toBe(401);
		expect((await rest('GET', '/controls', { token: agent.token, ua })).status).toBe(401);

		// The forged one came first; only the issued one is in the log.
		expect(await refusals(ua)).toMatchObject([{ subjectId: agent.grantId }]);
	});

	it('records at most five an hour for one connection', async () => {
		const agent = await connected();
		await revoke(agent.grantId);
		const ua = `refused-${randomUUID()}`;

		for (let i = 0; i < 7; i++) {
			expect((await rest('GET', '/controls', { token: agent.token, ua })).status).toBe(401);
		}

		expect(await refusals(ua)).toHaveLength(5);
	});
});
