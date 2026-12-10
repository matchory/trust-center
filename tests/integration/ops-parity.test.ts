import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * The guard the operations spec exists for (§Anti-goals): an action reachable
 * from one entry point and not another, or with a weaker check on one of
 * them. It passes today and is here for phase 1b, which moves the remaining
 * console routes onto operations: each one it moves joins the lists below.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-parity-'))
	});
});

/** The tool names MCP shows a person with `role`, through the real server. */
async function toolsFor(role: 'approver' | 'admin'): Promise<string[]> {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { buildMcpServer } = await import('../../src/lib/server/mcp/server');
	const server = buildMcpServer({
		db: getDb(),
		actor: {
			staffId: '00000000-0000-4000-8000-000000000000',
			role,
			via: { kind: 'oauth', grantId: '00000000-0000-4000-8000-000000000001', clientHost: 'x' }
		},
		locale: 'de'
	});
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	await server.connect(serverSide);
	const client = new Client({ name: 'parity', version: '1.0.0' });
	await client.connect(clientSide);
	const { tools } = await client.listTools();
	await client.close();
	return tools.map((tool) => tool.name).sort();
}

describe('operations parity', () => {
	it('every registered operation is an MCP tool for its role, with the same agent mode', async () => {
		const { listOperations } = await import('../../src/lib/server/ops/index');
		const operations = listOperations().filter((op) => !op.name.startsWith('test_'));
		expect(operations.length).toBeGreaterThan(0);

		const expected = (role: 'approver' | 'admin') =>
			operations
				.filter((op) => (role === 'admin' || op.role === 'approver') && op.agent !== 'never')
				.map((op) => op.name.replace('.', '_'))
				.sort();

		expect(await toolsFor('approver')).toEqual(expected('approver'));
		expect(await toolsFor('admin')).toEqual(expected('admin'));
	});

	// The JSON API serves every registered operation through one route, so
	// what can drift is the document a client reads: it must name the tools.
	it('the JSON API describes exactly the operations MCP offers, each with its role', async () => {
		const { listOperations } = await import('../../src/lib/server/ops/index');
		const { openApiDocument } = await import('../../src/lib/server/ops/openapi');
		const operations = listOperations().filter((op) => !op.name.startsWith('test_'));
		const { paths } = openApiDocument('https://trust.example.com', operations) as {
			paths: Record<string, { post: { operationId: string; 'x-required-role': string } }>;
		};

		expect(
			Object.values(paths)
				.map(({ post }) => post.operationId)
				.sort()
		).toEqual(await toolsFor('admin'));
		for (const op of operations.filter((candidate) => candidate.agent !== 'never')) {
			expect(paths[`/${op.name}`]!.post['x-required-role']).toBe(op.role);
		}
	});

	// A static check over the route modules, because what it guards is how
	// the module is written: a write that calls a data function and
	// `recordEvent` itself has its own checks, and is the drift this spec is
	// against. Each route moved onto operations in phase 1b joins the list.
	it.each([
		'src/routes/(admin)/admin/controls/[id=uuid]/+page.server.ts',
		'src/routes/(admin)/admin/controls/new/+page.server.ts',
		'src/routes/(admin)/admin/faq/[id=uuid]/+page.server.ts',
		'src/routes/(admin)/admin/faq/new/+page.server.ts',
		'src/routes/(admin)/admin/certifications/[id=uuid]/+page.server.ts',
		'src/routes/(admin)/admin/certifications/new/+page.server.ts',
		'src/routes/(admin)/admin/subprocessors/[id=uuid]/+page.server.ts',
		'src/routes/(admin)/admin/subprocessors/new/+page.server.ts',
		'src/routes/(admin)/admin/posture/[id=uuid]/+page.server.ts',
		'src/routes/(admin)/admin/posture/new/+page.server.ts',
		'src/routes/(admin)/admin/controls/groups/+page.server.ts',
		'src/routes/(admin)/admin/documents/categories/+page.server.ts',
		'src/routes/(admin)/admin/documents/[id=uuid]/+page.server.ts',
		'src/routes/(admin)/admin/documents/new/+page.server.ts'
	])('%s writes only through operations', (file) => {
		const source = readFileSync(file, 'utf8');
		const actions = source.slice(source.indexOf('export const actions'));

		expect(actions).toMatch(/formAction\(/);
		expect(source).not.toMatch(/recordEvent/);
		expect(source).not.toMatch(
			/saveMetaAction|saveTranslationsAction|saveTranslationsFromForm|removeAction/
		);
		// No data function that writes: they are the operations' to call.
		expect(source).not.toMatch(
			/\b(create|update|delete|set)(Control|Answer)(Translation|Evidence)?\b/
		);
		expect(source).not.toMatch(
			/\b(create|update|delete|set)(Certification|Subprocessor|Posture|ControlGroup|Category|Document|DocumentFile)(Translation)?\b|\b(addDocumentFile|setDocumentGroups)\b/
		);
		// Every exported action is a `formAction(…)`.
		// The one exemption is a multipart upload, which `formAction` cannot
		// carry; it is hand-written over `runOperation`, so it still goes
		// through the same checks and the same audit.
		const handWritten = file.includes('documents/[id=uuid]') ? ['uploadFile'] : [];
		const names = [...actions.matchAll(/^\t(\w+): /gm)]
			.map((match) => match[1])
			.filter((name) => !handWritten.includes(name!));
		const wrapped = [...actions.matchAll(/^\t(\w+): formAction\(/gm)].map((match) => match[1]);
		expect(wrapped).toEqual(names);
		if (handWritten.length > 0) expect(source).toMatch(/runOperation\(/);
	});
});
