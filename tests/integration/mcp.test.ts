import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { RequestEvent } from '@sveltejs/kit';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * Operations as MCP tools (operations spec §Transports), driven by the
 * official SDK client against the route handler itself. Stateless: every
 * request is authenticated and served on its own.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'mcp-'))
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
const clientIdUrl = `https://mcp-${randomUUID().slice(0, 8)}.example/client.json`;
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
	groupId = await createControlGroup(db, { slug: `mcp-${randomUUID().slice(0, 8)}` });

	// An admin-only operation, so an approver's call to it is a refusal.
	const { defineOperation } = await import('../../src/lib/server/ops/define');
	const { registerOperation } = await import('../../src/lib/server/ops/registry');
	registerOperation(
		defineOperation({
			name: 'test_mcp.admin_only',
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
	// Tool names are listed by hand, so a test operation reaches MCP only by
	// being added here; the next one is registered and left out on purpose.
	const { MCP_TOOLS } = await import('../../src/lib/server/mcp/tools');
	(MCP_TOOLS as Record<string, string>)['test_mcp.admin_only'] = 'test_mcp_admin_only';
	registerOperation(
		defineOperation({
			name: 'test_mcp.unbound',
			title: 'Run unbound operation',
			summary: 'Registered, with no MCP tool.',
			role: 'contributor',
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

type Role = 'admin' | 'approver';

/**
 * A connected agent for a fresh person, an approver unless `role` says
 * otherwise, who consented to the role they hold: their grant and an access
 * token. `staffId` connects another agent for a person who already has one.
 */
async function connected(input: { role?: Role; staffId?: string; resource?: string } = {}) {
	const { db, schema, createGrant, issueCode, exchangeCode } = await modules();
	const staffId = input.staffId ?? (await seedStaff(db));
	if (!input.staffId) staff.push(staffId);
	await db
		.update(schema.staffUser)
		.set({ lastLoginAt: new Date(), ...(input.role && { role: input.role }) })
		.where(eq(schema.staffUser.id, staffId));
	const [person] = await db
		.select({ role: schema.staffUser.role })
		.from(schema.staffUser)
		.where(eq(schema.staffUser.id, staffId));
	const grantId = await createGrant(db, {
		staffId,
		clientId: clientRowId,
		clientHost: 'agent.example',
		resource: input.resource ?? `${BASE}/mcp`,
		consentedRole: person!.role as Role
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
		clientIdUrl,
		resource: input.resource ?? `${BASE}/mcp`
	});
	return { staffId, grantId, token: tokens.access_token };
}

/** The route, called as SvelteKit calls it. */
async function route(request: Request): Promise<Response> {
	const { POST, GET } = await import('../../src/routes/mcp/+server');
	const event = {
		url: new URL(request.url),
		request,
		locals: {} as App.Locals,
		getClientAddress: () => '203.0.113.9'
	} as unknown as RequestEvent as never;
	return request.method === 'POST' ? POST(event) : GET(event);
}

async function client(token: string) {
	const sdk = new Client({ name: 'test-agent', version: '1.0.0' });
	await sdk.connect(
		new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
			fetch: (url, init) => route(new Request(url, init)),
			requestInit: { headers: { authorization: `Bearer ${token}` } }
		})
	);
	return sdk;
}

function parsed(result: unknown): unknown {
	const [first] = (result as { content: { type: string; text: string }[] }).content;
	return JSON.parse(first!.text);
}

describe('/mcp', () => {
	it('401 with WWW-Authenticate resource_metadata when no token', async () => {
		const response = await route(
			new Request(`${BASE}/mcp`, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					accept: 'application/json, text/event-stream'
				},
				body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
			})
		);
		expect(response.status).toBe(401);
		expect(response.headers.get('www-authenticate')).toBe(
			`Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`
		);
	});

	it('an invalid token is a 401 naming invalid_token', async () => {
		const response = await route(
			new Request(`${BASE}/mcp`, {
				method: 'POST',
				headers: { authorization: 'Bearer tca_forged', 'content-type': 'application/json' },
				body: '{}'
			})
		);
		expect(response.status).toBe(401);
		expect(response.headers.get('www-authenticate')).toMatch(/error="invalid_token"/);
	});

	// As at the JSON API: a token this server issued is recorded when refused,
	// a string it never issued is not.
	it('a refused token this server issued is recorded, a forged one is not', async () => {
		const { db, schema } = await modules();
		const agent = await connected();
		await db
			.update(schema.oauthGrant)
			.set({ revokedAt: new Date() })
			.where(eq(schema.oauthGrant.id, agent.grantId));
		const ua = `refused-${randomUUID()}`;
		const call = (token: string) =>
			route(
				new Request(`${BASE}/mcp`, {
					method: 'POST',
					headers: {
						authorization: `Bearer ${token}`,
						'content-type': 'application/json',
						'user-agent': ua
					},
					body: '{}'
				})
			);

		expect((await call('tca_forged')).status).toBe(401);
		expect((await call(agent.token)).status).toBe(401);

		const events = await db
			.select()
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'oauth_grant.access_token_refused'),
					eq(schema.auditEvent.ua, ua)
				)
			);
		expect(events).toMatchObject([
			{
				actorType: 'system',
				subjectId: agent.grantId,
				ip: '203.0.113.9',
				meta: { clientHost: 'agent.example', reason: 'grant_revoked' }
			}
		]);
	});

	it('tools/list for an approver lists controls_* and answers_*', async () => {
		const sdk = await client((await connected()).token);
		const { tools } = await sdk.listTools();
		const names = tools.map((tool) => tool.name);

		for (const name of [
			'controls_list',
			'controls_get',
			'controls_create',
			'controls_update',
			'controls_set_translations',
			'controls_delete',
			'answers_list',
			'answers_update'
		]) {
			expect(names).toContain(name);
		}
		// The role decides the list: an approver is not shown an admin's tools.
		expect(names).not.toContain('test_mcp_admin_only');
		const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
		expect(byName.controls_get!.annotations).toMatchObject({ readOnlyHint: true });
		expect(byName.controls_delete!.annotations).toMatchObject({ destructiveHint: true });
		expect(byName.controls_update!.inputSchema.properties).toHaveProperty('expectedUpdatedAt');
		await sdk.close();
	});

	it('an operation with no entry in the tool list is neither listed nor callable', async () => {
		const sdk = await client((await connected({ role: 'admin' })).token);
		const { tools } = await sdk.listTools();
		expect(tools.map((tool) => tool.name)).not.toContain('test_mcp_unbound');

		const result = await sdk.callTool({ name: 'test_mcp_unbound', arguments: {} });
		expect(result.isError).toBe(true);
		expect(parsed(result)).toMatchObject({ code: 'not_found' });
		await sdk.close();
	});

	it("every tool's annotations follow its operation", async () => {
		// The expectation is by operation name, not from the definitions' own
		// `readOnly` and `destructive`, which the server copies: a write whose
		// definition said `readOnly: true` would otherwise pass. The destructive
		// set is exactly the deletes and `agreements.retire_version`, which
		// withdraws what requesters sign; there is no other exception.
		const isRead = (name: string) => /\.(list|get|search|list_gaps)$/.test(name);
		const isDestructive = (name: string) => /\.(delete|delete_file|retire_version)$/.test(name);

		const { listOperations } = await import('../../src/lib/server/ops/index');
		const { toolName } = await import('../../src/lib/server/mcp/server');
		const callable = listOperations().filter((op) => op.agent !== 'never' && toolName(op));
		expect(callable.length).toBeGreaterThan(0);

		// An admin sees every tool an agent may call.
		const sdk = await client((await connected({ role: 'admin' })).token);
		const { tools } = await sdk.listTools();
		const byName = new Map(tools.map((tool) => [tool.name, tool]));

		for (const op of callable) {
			expect(op.readOnly === true, `${op.name} definition readOnly`).toBe(isRead(op.name));
			expect(op.destructive === true, `${op.name} definition destructive`).toBe(
				isDestructive(op.name)
			);
			const tool = byName.get(toolName(op)!);
			expect(tool, op.name).toBeDefined();
			expect(tool!.annotations, op.name).toEqual({
				title: op.title,
				readOnlyHint: isRead(op.name),
				destructiveHint: isDestructive(op.name),
				idempotentHint: isRead(op.name)
			});
		}
		await sdk.close();
	});

	it("every tool carries its operation's title", async () => {
		const { listOperations } = await import('../../src/lib/server/ops/index');
		const { toolName } = await import('../../src/lib/server/mcp/server');
		const sdk = await client((await connected({ role: 'admin' })).token);
		const { tools } = await sdk.listTools();
		const byName = new Map(tools.map((tool) => [tool.name, tool]));

		for (const op of listOperations().filter(
			(candidate) => candidate.agent !== 'never' && toolName(candidate)
		)) {
			const tool = byName.get(toolName(op)!);
			expect(tool?.title, op.name).toBe(op.title);
			expect(tool?.annotations?.title, op.name).toBe(op.title);
		}
		await sdk.close();
	});

	it('controls_update writes an audit event naming the person and the client host', async () => {
		const { db, schema } = await modules();
		const agent = await connected();
		const sdk = await client(agent.token);

		const created = parsed(
			await sdk.callTool({
				name: 'controls_create',
				arguments: { slug: `mcp-${randomUUID().slice(0, 8)}`, groupId, status: 'planned' }
			})
		) as { id: string; slug: string; updatedAt: string };
		controls.push(created.id);

		const result = await sdk.callTool({
			name: 'controls_update',
			arguments: {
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
		expect(result.isError).toBeFalsy();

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
		await sdk.close();
	});

	it('a publish returns a tool error with confirmation_required and the pending action id', async () => {
		const agent = await connected();
		const sdk = await client(agent.token);
		const created = parsed(
			await sdk.callTool({
				name: 'controls_create',
				arguments: { slug: `mcp-${randomUUID().slice(0, 8)}`, groupId }
			})
		) as { id: string; slug: string; updatedAt: string };
		controls.push(created.id);

		const result = await sdk.callTool({
			name: 'controls_update',
			arguments: {
				id: created.id,
				expectedUpdatedAt: created.updatedAt,
				slug: created.slug,
				groupId,
				// The control as created, published: a publish asks for nothing else.
				status: 'planned',
				position: 0,
				published: true,
				evidence: []
			}
		});

		expect(result.isError).toBe(true);
		expect(parsed(result)).toMatchObject({
			code: 'confirmation_required',
			pendingActionId: expect.any(String)
		});
		await sdk.close();
	});

	it('a forbidden call is audited as mcp.call_refused with the operation name, person and client host', async () => {
		const { db, schema } = await modules();
		const agent = await connected();
		const sdk = await client(agent.token);

		const result = await sdk.callTool({ name: 'test_mcp_admin_only', arguments: {} });

		expect(result.isError).toBe(true);
		expect(parsed(result)).toMatchObject({ code: 'forbidden' });
		const [event] = await db
			.select()
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'mcp.call_refused'),
					eq(schema.auditEvent.subjectId, agent.grantId)
				)
			);
		expect(event).toMatchObject({
			actorId: agent.staffId,
			actorClientHost: 'agent.example',
			meta: { operation: 'test_mcp.admin_only' }
		});
		await sdk.close();
	});

	describe('the role a person consented to', () => {
		async function setRole(staffId: string, role: Role) {
			const { db, schema } = await modules();
			await db.update(schema.staffUser).set({ role }).where(eq(schema.staffUser.id, staffId));
		}
		/** The role the Agents page shows the connection acting with. */
		async function shownRole(agent: { staffId: string; grantId: string }) {
			const { db } = await modules();
			const { listGrants } = await import('../../src/lib/server/oauth/grants');
			const rows = await listGrants(db, { staffId: agent.staffId });
			return rows.find((row) => row.id === agent.grantId)?.role;
		}
		async function adminOnly(token: string) {
			const sdk = await client(token);
			const names = (await sdk.listTools()).tools.map((tool) => tool.name);
			const result = await sdk.callTool({ name: 'test_mcp_admin_only', arguments: {} });
			await sdk.close();
			return { listed: names.includes('test_mcp_admin_only'), result };
		}

		it('a promotion gives an existing agent nothing', async () => {
			const agent = await connected({ role: 'approver' });
			await setRole(agent.staffId, 'admin');

			const { listed, result } = await adminOnly(agent.token);

			expect(result.isError).toBe(true);
			expect(parsed(result)).toMatchObject({ code: 'forbidden' });
			expect(listed).toBe(false);
			expect(await shownRole(agent)).toBe('approver');
		});

		it('a demotion reaches an existing agent at once', async () => {
			const agent = await connected({ role: 'admin' });
			expect((await adminOnly(agent.token)).listed).toBe(true);
			await setRole(agent.staffId, 'approver');

			const { listed, result } = await adminOnly(agent.token);

			expect(result.isError).toBe(true);
			expect(parsed(result)).toMatchObject({ code: 'forbidden' });
			expect(listed).toBe(false);
			expect(await shownRole(agent)).toBe('approver');
		});

		it('a consent given after a promotion acts with the new role', async () => {
			const first = await connected({ role: 'approver' });
			await setRole(first.staffId, 'admin');

			const again = await connected({ staffId: first.staffId });
			const { listed, result } = await adminOnly(again.token);

			expect(result.isError).toBeFalsy();
			expect(listed).toBe(true);
			expect(await shownRole(again)).toBe('admin');
		});
	});

	describe('protocol versions', () => {
		// Clients on 2026-07-28 send no `initialize`: they probe with
		// `server/discover` and carry the version on every request. The 1.x SDK
		// refused them with a 400 naming the version.
		it('a client on 2026-07-28 is served the same tools and results', async () => {
			const { token } = await connected();
			const sdk = new Client(
				{ name: 'test-agent', version: '1.0.0' },
				{ versionNegotiation: { mode: { pin: '2026-07-28' } } }
			);
			await sdk.connect(
				new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
					fetch: (url, init) => route(new Request(url, init)),
					requestInit: { headers: { authorization: `Bearer ${token}` } }
				})
			);
			expect(sdk.getNegotiatedProtocolVersion()).toBe('2026-07-28');
			expect(sdk.getInstructions()).toMatch(/confirmation_required/);

			const { tools } = await sdk.listTools();
			const get = tools.find((tool) => tool.name === 'controls_get');
			expect(get?.annotations).toMatchObject({ readOnlyHint: true });
			expect(tools.map((tool) => tool.name)).not.toContain('test_mcp_admin_only');

			const refused = await sdk.callTool({ name: 'test_mcp_admin_only', arguments: {} });
			expect(refused.isError).toBe(true);
			expect(parsed(refused)).toMatchObject({ code: 'forbidden' });
			await sdk.close();
		});

		it('a client initializing with 2025-03-26 is still served on it', async () => {
			const { token } = await connected();
			const response = await route(
				new Request(`${BASE}/mcp`, {
					method: 'POST',
					headers: {
						authorization: `Bearer ${token}`,
						'content-type': 'application/json',
						accept: 'application/json, text/event-stream'
					},
					body: JSON.stringify({
						jsonrpc: '2.0',
						id: 1,
						method: 'initialize',
						params: {
							protocolVersion: '2025-03-26',
							capabilities: {},
							clientInfo: { name: 'old-agent', version: '1.0.0' }
						}
					})
				})
			);
			expect(response.status).toBe(200);
			expect(response.headers.get('content-type')).toMatch(/^application\/json/);
			expect(await response.json()).toMatchObject({
				result: { protocolVersion: '2025-03-26', serverInfo: { name: 'trust-center' } }
			});
		});

		it('the default client negotiates a 2025 version, as before', async () => {
			const sdk = await client((await connected()).token);
			expect(sdk.getNegotiatedProtocolVersion()).toMatch(/^2025-/);
			await sdk.close();
		});

		describe('a request in the 2026-07-28 shape', () => {
			const V = '2026-07-28';
			/** A request as a 2026-07-28 client sends it: the envelope in the body, mirrored in headers. */
			const modern = (token: string | null, method: string, params: Record<string, unknown> = {}) =>
				route(
					new Request(`${BASE}/mcp`, {
						method: 'POST',
						headers: {
							...(token && { authorization: `Bearer ${token}` }),
							'content-type': 'application/json',
							accept: 'application/json, text/event-stream',
							'mcp-protocol-version': V,
							'mcp-method': method,
							...(typeof params.name === 'string' && { 'mcp-name': params.name })
						},
						body: JSON.stringify({
							jsonrpc: '2.0',
							id: 1,
							method,
							params: {
								...params,
								_meta: {
									'io.modelcontextprotocol/protocolVersion': V,
									'io.modelcontextprotocol/clientInfo': { name: 'raw-agent', version: '1.0.0' },
									'io.modelcontextprotocol/clientCapabilities': {}
								}
							}
						})
					})
				);
			const text = async (response: Response) => {
				const { result } = (await response.json()) as { result: unknown };
				return parsed(result);
			};

			// The answer is whole when the handler returns: in SSE mode a call that
			// sent anything before its result would be cut off by the handler's close.
			it('a tool call is answered with a JSON body, and the SDK does not warn per request', async () => {
				const { token } = await connected();
				const warn = vi.spyOn(console, 'warn');
				try {
					const response = await modern(token, 'tools/call', {
						name: 'controls_list',
						arguments: {}
					});
					expect(response.status).toBe(200);
					expect(response.headers.get('content-type')).toMatch(/^application\/json/);
					expect(response.headers.get('cache-control')).toBe('no-store');
					expect(await text(response)).toBeInstanceOf(Object);
					expect(warn).not.toHaveBeenCalled();
				} finally {
					warn.mockRestore();
				}
			});

			it('no token is a 401 naming the resource metadata', async () => {
				const response = await modern(null, 'tools/list');
				expect(response.status).toBe(401);
				expect(response.headers.get('www-authenticate')).toBe(
					`Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`
				);
			});

			it('a token issued for the JSON API is a 401 naming invalid_token', async () => {
				const { token } = await connected({ resource: `${BASE}/api/v2` });
				const response = await modern(token, 'tools/list');
				expect(response.status).toBe(401);
				expect(response.headers.get('www-authenticate')).toMatch(/error="invalid_token"/);
			});

			it("a service principal's token is a 401 naming invalid_token", async () => {
				const { db, schema } = await modules();
				const store = await import('../../src/lib/server/service-principals/store');
				const { issuePrincipalToken } =
					await import('../../src/lib/server/service-principals/tokens');
				const byStaffId = await seedStaff(db);
				staff.push(byStaffId);
				const { id } = await store.createPrincipal(db, {
					name: 'CRM sync',
					description: '',
					scopes: ['content:read'],
					labelIds: [],
					byStaffId
				});
				try {
					const added = await store.addSecretCredential(db, {
						principalId: id,
						expiresAt: null,
						byStaffId
					});
					if (typeof added !== 'object' || added === null) throw new Error('secret not added');
					const issued = await issuePrincipalToken(db, {
						principalId: id,
						credentialId: added.credentialId,
						scopes: ['content:read'],
						resource: `${BASE}/api/v2`,
						now: new Date(),
						caller: { ip: '203.0.113.20', ua: 'test' }
					});
					const response = await modern(issued.access_token, 'tools/list');
					expect(response.status).toBe(401);
					expect(response.headers.get('www-authenticate')).toMatch(/error="invalid_token"/);
				} finally {
					await db
						.delete(schema.servicePrincipalToken)
						.where(eq(schema.servicePrincipalToken.principalId, id));
					await db
						.delete(schema.servicePrincipalCredential)
						.where(eq(schema.servicePrincipalCredential.principalId, id));
					await db.delete(schema.servicePrincipal).where(eq(schema.servicePrincipal.id, id));
				}
			});

			it('a disabled person is a 401 naming invalid_token', async () => {
				const { db, schema } = await modules();
				const agent = await connected();
				await db
					.update(schema.staffUser)
					.set({ disabledAt: new Date() })
					.where(eq(schema.staffUser.id, agent.staffId));
				const response = await modern(agent.token, 'tools/list');
				expect(response.status).toBe(401);
				expect(response.headers.get('www-authenticate')).toMatch(/error="invalid_token"/);
			});

			it('requests over MCP_RATE_LIMIT_PER_MINUTE get 429', async () => {
				const { token } = await connected();
				for (let i = 0; i < RATE_LIMIT; i++) {
					expect((await modern(token, 'tools/list')).status).toBe(200);
				}
				const refused = await modern(token, 'tools/list');
				expect(refused.status).toBe(429);
				expect(await refused.json()).toEqual({ error: 'rate_limited' });
			});

			it('a publish waits for the person, as on 2025', async () => {
				const { db, schema } = await modules();
				const agent = await connected();
				const created = (await text(
					await modern(agent.token, 'tools/call', {
						name: 'controls_create',
						arguments: { slug: `mcp-${randomUUID().slice(0, 8)}`, groupId }
					})
				)) as { id: string; slug: string; updatedAt: string };
				controls.push(created.id);

				const response = await modern(agent.token, 'tools/call', {
					name: 'controls_update',
					arguments: {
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
				const { result } = (await response.json()) as { result: { isError?: boolean } };
				expect(result.isError).toBe(true);
				const answer = parsed(result) as { code: string; pendingActionId: string };
				expect(answer.code).toBe('confirmation_required');

				const [pending] = await db
					.select()
					.from(schema.pendingAction)
					.where(eq(schema.pendingAction.id, answer.pendingActionId));
				expect(pending).toMatchObject({ grantId: agent.grantId, operation: 'controls.update' });
				const [control] = await db
					.select({ published: schema.control.published })
					.from(schema.control)
					.where(eq(schema.control.id, created.id));
				expect(control!.published).toBe(false);
			});

			it('a forbidden call is audited as mcp.call_refused, as on 2025', async () => {
				const { db, schema } = await modules();
				const agent = await connected();
				const response = await modern(agent.token, 'tools/call', {
					name: 'test_mcp_admin_only',
					arguments: {}
				});
				expect(await text(response)).toMatchObject({ code: 'forbidden' });
				const [event] = await db
					.select()
					.from(schema.auditEvent)
					.where(
						and(
							eq(schema.auditEvent.action, 'mcp.call_refused'),
							eq(schema.auditEvent.subjectId, agent.grantId)
						)
					);
				expect(event).toMatchObject({
					actorId: agent.staffId,
					actorClientHost: 'agent.example',
					meta: { operation: 'test_mcp.admin_only' }
				});
			});

			it('a refusal for a version this server does not speak is logged clipped, as a warning', async () => {
				const { token } = await connected();
				const error = vi.spyOn(console, 'error');
				const warn = vi.spyOn(console, 'warn');
				const version = `2099-01-01${'x'.repeat(5000)}`;
				try {
					const response = await route(
						new Request(`${BASE}/mcp`, {
							method: 'POST',
							headers: {
								authorization: `Bearer ${token}`,
								'content-type': 'application/json',
								accept: 'application/json, text/event-stream',
								'mcp-protocol-version': V,
								'mcp-method': 'tools/list'
							},
							body: JSON.stringify({
								jsonrpc: '2.0',
								id: 1,
								method: 'tools/list',
								params: {
									_meta: {
										'io.modelcontextprotocol/protocolVersion': version,
										'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '1' },
										'io.modelcontextprotocol/clientCapabilities': {}
									}
								}
							})
						})
					);
					expect(response.status).toBeGreaterThanOrEqual(400);
					expect(error).not.toHaveBeenCalled();
					const lines = warn.mock.calls.map(([line]) => String(line));
					expect(lines.length).toBeGreaterThan(0);
					for (const line of lines) expect(line.length).toBeLessThan(400);
				} finally {
					error.mockRestore();
					warn.mockRestore();
				}
			});
		});
	});

	it('an unknown tool is an error, not a crash', async () => {
		const sdk = await client((await connected()).token);
		const result = await sdk.callTool({ name: 'nothing_here', arguments: {} });
		expect(result.isError).toBe(true);
		expect(parsed(result)).toMatchObject({ code: 'not_found' });
		await sdk.close();
	});

	it('/mcp accepts a body of maxUploadBytes encoded', async () => {
		const { db, schema } = await modules();
		const agent = await connected();
		const sdk = await client(agent.token);

		const [category] = await db
			.insert(schema.documentCategory)
			.values({ slug: `mcp-cat-${randomUUID().slice(0, 8)}` })
			.returning({ id: schema.documentCategory.id });
		categories.push(category!.id);
		const created = parsed(
			await sdk.callTool({
				name: 'documents_create',
				arguments: {
					slug: `mcp-${randomUUID().slice(0, 8)}`,
					categoryId: category!.id,
					tier: 'request'
				}
			})
		) as { id: string };
		documents.push(created.id);

		// A readable PDF with 5 MiB of trailing bytes: more than the transport's
		// 4 MiB default once encoded, well under the console's ceiling.
		const doc = await PDFDocument.create();
		doc.addPage();
		const head = await doc.save();
		const bytes = new Uint8Array(5 * 1024 * 1024);
		bytes.set(head);

		const result = await sdk.callTool({
			name: 'documents_upload_file',
			arguments: {
				documentId: created.id,
				locale: 'de',
				filename: 'large.pdf',
				contentBase64: Buffer.from(bytes).toString('base64'),
				validFrom: null,
				validUntil: null
			}
		});
		expect(result.isError).toBeFalsy();
		expect(parsed(result)).toMatchObject({ version: 1, sizeBytes: bytes.length, pageCount: 1 });
		await sdk.close();
	});

	it('requests over MCP_RATE_LIMIT_PER_MINUTE get 429', async () => {
		const { db, schema } = await modules();
		const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
		const { grantId, token } = await connected();
		const call = () =>
			route(
				new Request(`${BASE}/mcp`, {
					method: 'POST',
					headers: {
						authorization: `Bearer ${token}`,
						'content-type': 'application/json',
						accept: 'application/json, text/event-stream'
					},
					body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
				})
			);
		for (let i = 0; i < RATE_LIMIT; i++) expect((await call()).status).not.toBe(429);

		// Half the window gone, so the wait left is distinct from the window.
		await db
			.update(schema.rateLimit)
			.set({ windowStart: sql`now() - interval '30 seconds'` })
			.where(eq(schema.rateLimit.key, rateLimitKey('mcp:grant', grantId)));

		const refused = await call();
		expect(refused.status).toBe(429);
		const wait = Number(refused.headers.get('retry-after'));
		expect(wait).toBeGreaterThan(0);
		expect(wait).toBeLessThanOrEqual(30);
	});

	// The transport takes up to a hundred messages in one request, so a limit
	// counted per request is a limit a hundred times the one configured.
	it('each message of a batch counts against the limit', async () => {
		const { token } = await connected();
		const post = (body: unknown) =>
			route(
				new Request(`${BASE}/mcp`, {
					method: 'POST',
					headers: {
						authorization: `Bearer ${token}`,
						'content-type': 'application/json',
						accept: 'application/json, text/event-stream'
					},
					body: JSON.stringify(body)
				})
			);
		const ping = (id: number) => ({ jsonrpc: '2.0', id, method: 'ping' });

		// One short of the allowance in a single request: answered, every one.
		const batch = await post(Array.from({ length: RATE_LIMIT - 1 }, (_, i) => ping(i + 1)));
		expect(batch.status).toBe(200);
		expect(await batch.json()).toHaveLength(RATE_LIMIT - 1);

		expect((await post(ping(100))).status).toBe(200);
		expect((await post(ping(101))).status).toBe(429);
	});

	// The allowance is spent before the body is read, as at `/api/v2`: a caller
	// over its limit costs the server no upload. A body that fails when read
	// shows whether it was.
	it('a caller over the limit is refused before its body is read', async () => {
		const { token } = await connected();
		const post = (body: BodyInit) =>
			route(
				new Request(`${BASE}/mcp`, {
					method: 'POST',
					headers: {
						authorization: `Bearer ${token}`,
						'content-type': 'application/json',
						accept: 'application/json, text/event-stream'
					},
					body,
					duplex: 'half'
				} as RequestInit)
			);
		for (let i = 0; i < RATE_LIMIT; i++) {
			expect((await post(JSON.stringify({ jsonrpc: '2.0', id: i, method: 'ping' }))).status).toBe(
				200
			);
		}

		let read = false;
		// No high-water mark, so nothing is pulled until somebody reads.
		const unreadable = new ReadableStream(
			{
				pull() {
					read = true;
					throw new Error('the body was read');
				}
			},
			{ highWaterMark: 0 }
		);
		expect((await post(unreadable)).status).toBe(429);
		expect(read).toBe(false);
	});

	it('a body that is not JSON is a parse error, and is counted once', async () => {
		const { token } = await connected();
		const post = (body: string) =>
			route(
				new Request(`${BASE}/mcp`, {
					method: 'POST',
					headers: {
						authorization: `Bearer ${token}`,
						'content-type': 'application/json',
						accept: 'application/json, text/event-stream'
					},
					body
				})
			);

		const response = await post('{not json');
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: { code: -32700 } });

		for (let i = 1; i < RATE_LIMIT; i++) {
			expect((await post(JSON.stringify({ jsonrpc: '2.0', id: i, method: 'ping' }))).status).toBe(
				200
			);
		}
		expect((await post('{not json')).status).toBe(429);
	});
});
