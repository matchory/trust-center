import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * A fault inside an operation, as an agent sees it (operations spec
 * §Transports): drizzle's message carries the failed SQL and its parameters,
 * and the MCP SDK answers a thrown error with its message. The agent is told
 * that something failed and under which id; the operator's log has the rest.
 */
beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'mcp-faults-'))
	});
});

let staffId: string;
let clientId: string;
let grantId: string;

afterAll(async () => {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	await getDb().delete(schema.oauthGrant).where(eq(schema.oauthGrant.id, grantId));
	await getDb().delete(schema.oauthClient).where(eq(schema.oauthClient.id, clientId));
	await getDb().delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

it('a database fault reaches the agent as an internal error and the operator as a log line', async () => {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { buildMcpServer } = await import('../../src/lib/server/mcp/server');
	const { defineOperation } = await import('../../src/lib/server/ops/define');
	const { registerOperation } = await import('../../src/lib/server/ops/registry');
	const schema = await import('../../src/lib/server/db/schema');
	const db = getDb();
	staffId = await seedStaff(db);
	// A real grant: the runner reads the role its person consented to from it.
	const [clientRow] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl: `https://x/client.json?${staffId}`,
			host: 'x',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning();
	clientId = clientRow!.id;
	const [grant] = await db
		.insert(schema.oauthGrant)
		.values({
			staffUserId: staffId,
			clientId,
			clientHost: 'x',
			resource: 'https://trust.example.com/mcp',
			consentedRole: 'approver'
		})
		.returning();
	grantId = grant!.id;
	// MCP lists only the operations its own table names, so a test operation
	// is given a tool there as well as registered.
	const { MCP_TOOLS } = await import('../../src/lib/server/mcp/tools');
	Object.assign(MCP_TOOLS, { 'test_mcp_faults.divide': 'test_mcp_faults_divide' });
	registerOperation(
		defineOperation({
			name: 'test_mcp_faults.divide',
			title: 'Test divide',
			summary: 'Fails in the database.',
			role: 'approver',
			scope: null,
			agent: 'allowed',
			input: z.object({ secret: z.string() }),
			output: z.object({}),
			run: async (ctx, input) => {
				await ctx.db.execute(sql`select 1 / 0 as leaked_sql, ${input.secret}::text`);
				return {};
			}
		})
	);

	const server = buildMcpServer({
		db,
		actor: {
			kind: 'staff',
			staffId,
			role: 'approver',
			via: { kind: 'oauth', grantId, clientHost: 'x' }
		},
		locale: 'de'
	});
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	await server.connect(serverSide);
	const client = new Client({ name: 'faults', version: '1.0.0' });
	await client.connect(clientSide);
	const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

	// Whatever the transport made of it: a tool result, or a protocol error.
	const answer = await client
		.callTool({ name: 'test_mcp_faults_divide', arguments: { secret: 'hunter2-parameter' } })
		.catch((error: Error) => ({ thrown: error.message }));
	await client.close();
	const lines = logged.mock.calls.map((call) => String(call[0]));
	logged.mockRestore();

	const text = JSON.stringify(answer);
	expect(answer).toMatchObject({ isError: true });
	const body = JSON.parse((answer as { content: { text: string }[] }).content[0]!.text);
	expect(body).toEqual({ code: 'internal', id: expect.any(String) });
	expect(text).not.toMatch(/Failed query/);
	expect(text).not.toMatch(/leaked_sql|select|hunter2-parameter/);

	const line = lines.find((entry) => entry.includes(body.id));
	expect(JSON.parse(line ?? 'null')).toMatchObject({
		level: 'error',
		operation: 'test_mcp_faults.divide',
		code: '22012',
		message: expect.stringContaining('Failed query')
	});
});
