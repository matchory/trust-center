import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * The guard the operations spec exists for (§Anti-goals): an action reachable
 * from one entry point and not another, or with a weaker check on one of
 * them. The tool list is checked against operations registered here, one per
 * rule, because every operation the product has today is open to approvers
 * and to agents: a list computed from the registry would agree with a filter
 * that had stopped filtering.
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

	const { defineOperation } = await import('../../src/lib/server/ops/define');
	const { registerOperation } = await import('../../src/lib/server/ops/registry');
	const probe = {
		title: 'Probe operation',
		summary: 'A probe.',
		scope: null,
		input: z.object({}),
		output: z.object({})
	};
	const run = async () => ({});
	// Tool names are listed by hand (mcp/tools.ts), so a probe reaches MCP only
	// by being added; `never` stays out, as it would in the real map.
	const { MCP_TOOLS } = await import('../../src/lib/server/mcp/tools');
	Object.assign(MCP_TOOLS, {
		'test_parity.approver': 'test_parity_approver',
		'test_parity.admin': 'test_parity_admin'
	});
	for (const op of [
		{ ...probe, name: 'test_parity.approver', role: 'approver', agent: 'allowed', run },
		{ ...probe, name: 'test_parity.admin', role: 'admin', agent: 'confirm', run },
		{ ...probe, name: 'test_parity.never', role: 'approver', agent: 'never', run }
	] as const) {
		registerOperation(defineOperation(op));
	}
});

/** The tool names MCP shows a person with `role`, through the real server. */
async function toolsFor(role: 'approver' | 'admin'): Promise<string[]> {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { buildMcpServer } = await import('../../src/lib/server/mcp/server');
	const server = buildMcpServer({
		db: getDb(),
		actor: {
			kind: 'staff',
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

const ADMIN_ROUTES = 'src/routes/(admin)/admin';

/**
 * Every console route that has moved onto operations, read from the tree: a
 * route joins by importing `formAction` or `saveAction`, so none is forgotten
 * by a list kept by hand. (A route on `saveAction` alone, such as a create page
 * whose one save runs several operations, was once missed this way.)
 */
const operationRoutes = readdirSync(ADMIN_ROUTES, { recursive: true, encoding: 'utf8' })
	.filter((file) => file.endsWith('+page.server.ts'))
	.map((file) => join(ADMIN_ROUTES, file))
	.filter((file) => /\b(formAction|saveAction)\b/.test(readFileSync(file, 'utf8')))
	.sort();

describe('operations parity', () => {
	it("the tool list follows the person's role and what an agent may call", async () => {
		const approver = await toolsFor('approver');
		const admin = await toolsFor('admin');

		expect(approver).toContain('test_parity_approver');
		expect(admin).toContain('test_parity_approver');
		expect(admin).toContain('test_parity_admin');
		expect(approver).not.toContain('test_parity_admin');
		expect(approver).not.toContain('test_parity_never');
		expect(admin).not.toContain('test_parity_never');
	});

	it('every registered operation an agent may call is an MCP tool', async () => {
		const { listOperations } = await import('../../src/lib/server/ops/index');
		const callable = listOperations()
			// `pending_actions.get` is REST only: no entry in MCP_TOOLS, by design.
			.filter((op) => op.agent !== 'never' && op.name !== 'pending_actions.get')
			.map((op) => op.name.replace('.', '_'))
			.sort();

		expect(callable).toContain('controls_update');
		expect(await toolsFor('admin')).toEqual(callable);
	});

	it('the routes on operations are found in the tree', () => {
		expect(operationRoutes).toContain(join(ADMIN_ROUTES, 'controls/[id=uuid]/+page.server.ts'));
		expect(operationRoutes).toContain(join(ADMIN_ROUTES, 'faq/new/+page.server.ts'));
		expect(operationRoutes).toContain(
			join(ADMIN_ROUTES, 'agreements/[id=uuid]/versions/[versionId=uuid]/+page.server.ts')
		);
	});

	// The REST API serves what its bindings name, so what can drift is the
	// document a client reads: it must name every bound operation, and every
	// MCP tool must be one of them.
	it('the REST document describes every bound operation, and every MCP tool is one', async () => {
		const { listOperations } = await import('../../src/lib/server/ops/index');
		const { CLIENT_OPERATION_IDS, openApiDocument } =
			await import('../../src/lib/server/rest/openapi');
		const { REST_BINDINGS } = await import('../../src/lib/server/rest/bindings');
		const operations = listOperations().filter((op) => !op.name.startsWith('test_'));
		const { paths } = openApiDocument('https://trust.example.com', operations) as {
			paths: Record<string, Record<string, { operationId: string; 'x-required-role': string }>>;
		};

		const described = Object.values(paths).flatMap((item) => Object.values(item));
		expect(described.map(({ operationId }) => operationId).sort()).toEqual(
			[...REST_BINDINGS.map((binding) => binding.operation), ...CLIENT_OPERATION_IDS].sort()
		);
		const roles = new Map(described.map((item) => [item.operationId, item['x-required-role']]));
		for (const op of operations) expect(roles.get(op.name), op.name).toBe(op.role);

		const documented = new Set(described.map(({ operationId }) => operationId.replace('.', '_')));
		for (const tool of (await toolsFor('admin')).filter((name) => !name.startsWith('test_'))) {
			expect(documented.has(tool), tool).toBe(true);
		}
	});

	// A static check over the route modules, because what it guards is how
	// the module is written: a write that calls a data function and
	// `recordEvent` itself has its own checks, and is the drift this spec is
	// against.
	it.each(operationRoutes)('%s writes only through operations', (file) => {
		const source = readFileSync(file, 'utf8');
		const actions = source.slice(source.indexOf('export const actions'));

		expect(source).not.toMatch(/recordEvent/);
		expect(source).not.toMatch(
			/saveMetaAction|saveTranslationsAction|saveTranslationsFromForm|removeAction/
		);
		// No data function that writes: they are the operations' to call.
		expect(source).not.toMatch(
			/\b(create|update|delete|set)(Control|Answer)(Translation|Evidence)?\b/
		);
		expect(source).not.toMatch(
			/\b(create|update|delete|set)(Certification|Subprocessor|Posture|ControlGroup|Category|Document|DocumentFile|Update)(Translation)?\b|\b(addDocumentFile|setDocumentGroups|setUpdateSubprocessors|setSubprocessorLogo|reorderSubprocessors|setVersionBody|publishVersion|retireVersion)\b/
		);
		// The agreements' and updates' writers by name, the template's and the
		// version's being outside the pattern above. Not followed by a colon:
		// the template editor's form action is itself named `createVersion`.
		expect(source).not.toMatch(
			/\b(createTemplate|updateTemplate|setTemplateTranslation|createVersion|createUpdate|updateUpdate|deleteUpdate|setUpdateTranslation|setUpdateSubprocessors)\b(?!:)/
		);
		// Every exported action is a `formAction(…)` or, for an editor's one save
		// over several operations, a `saveAction(…)`, with two exemptions. A
		// multipart upload, which `formAction` cannot carry, is hand-written over
		// `runConsoleOperation`, so it still goes through the same checks and the same
		// audit. An agreement body's import writes nothing: it hands the text
		// back for `saveBody` to write, so it has no operation to run.
		const uploads = file.includes('documents/[id=uuid]') ? ['uploadFile'] : [];
		const readOnly = file.includes('versions/[versionId=uuid]') ? ['import'] : [];
		const handWritten = [...uploads, ...readOnly];
		const names = [...actions.matchAll(/^\t(\w+): /gm)]
			.map((match) => match[1])
			.filter((name) => !handWritten.includes(name!));
		const wrapped = [...actions.matchAll(/^\t(\w+): (?:formAction|saveAction)\(/gm)].map(
			(match) => match[1]
		);
		expect(names.length).toBeGreaterThan(0);
		expect(wrapped).toEqual(names);
		if (uploads.length > 0) expect(source).toMatch(/runConsoleOperation\(/);
	});
});
