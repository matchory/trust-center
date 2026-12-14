import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { RequestEvent } from '@sveltejs/kit';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';
import { seedStaff } from '../setup/fixtures';

/**
 * The contributor role at the operations layer (M2.1): a person who may read
 * the answer library and report a gap, and nothing else, whether they act in
 * the console or through an agent. Agents are driven through the MCP route, as
 * production derives their role there (`lowerRole`), not by handing the runner
 * a role.
 */
const BASE = 'https://trust.example.com';
const REDIRECT = 'http://127.0.0.1:1/callback';
const clientIdUrl = `https://contrib-${randomUUID().slice(0, 8)}.example/client.json`;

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'contrib-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	const { createGrant } = await import('../../src/lib/server/oauth/grants');
	const { issueCode, exchangeCode } = await import('../../src/lib/server/oauth/tokens');
	const { toolName } = await import('../../src/lib/server/mcp/server');
	const { createAnswer, setAnswerTranslation } =
		await import('../../src/lib/server/content/answers');
	return {
		db: getDb(),
		schema,
		runOperation,
		getOperation,
		createGrant,
		issueCode,
		exchangeCode,
		toolName,
		createAnswer,
		setAnswerTranslation
	};
}

type Role = 'admin' | 'approver' | 'contributor';

const staff: string[] = [];
const grants: string[] = [];
const questions: string[] = [];
const categories: string[] = [];
let clientRowId: string;

beforeAll(async () => {
	const { db, schema } = await modules();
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
});

// Every table that references what this file creates: tokens and pending
// actions reference the grant, the grant references the person and the client.
afterAll(async () => {
	const { db, schema } = await modules();
	if (grants.length > 0) {
		await db.delete(schema.pendingAction).where(inArray(schema.pendingAction.grantId, grants));
		await db.delete(schema.oauthToken).where(inArray(schema.oauthToken.grantId, grants));
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, grants));
	}
	await db.delete(schema.oauthClient).where(eq(schema.oauthClient.id, clientRowId));
	if (questions.length > 0) {
		await db.delete(schema.answerGap).where(inArray(schema.answerGap.question, questions));
	}
	await deleteAnswerCategories(db, categories);
	if (staff.length > 0) {
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
	}
});

async function person(role: Role): Promise<string> {
	const { db, schema } = await modules();
	const id = await seedStaff(db);
	staff.push(id);
	await db.update(schema.staffUser).set({ role }).where(eq(schema.staffUser.id, id));
	return id;
}

async function asConsole(staffId: string, name: string, input: unknown) {
	const { db, runOperation, getOperation } = await modules();
	return runOperation(
		getOperation(name)!,
		{ kind: 'staff', staffId, via: { kind: 'console' } },
		input,
		{ db }
	);
}

/** An agent for `staffId` whose grant consented to `consented`, as the route sees it. */
async function agentFor(staffId: string, consented: Role) {
	const { db, createGrant, issueCode, exchangeCode } = await modules();
	const grantId = await createGrant(db, {
		staffId,
		clientId: clientRowId,
		clientHost: 'agent.example',
		resource: `${BASE}/mcp`,
		consentedRole: consented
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
		resource: `${BASE}/mcp`
	});
	const sdk = new Client({ name: 'test-agent', version: '1.0.0' });
	await sdk.connect(
		new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
			fetch: async (url, init) => {
				const { POST, GET } = await import('../../src/routes/mcp/+server');
				const request = new Request(url, init);
				const event = {
					url: new URL(request.url),
					request,
					locals: {} as App.Locals,
					getClientAddress: () => '203.0.113.9'
				} as unknown as RequestEvent as never;
				return request.method === 'POST' ? POST(event) : GET(event);
			},
			requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } }
		})
	);
	return sdk;
}

function parsed(result: unknown): unknown {
	const [first] = (result as { content: { type: string; text: string }[] }).content;
	return JSON.parse(first!.text);
}

// Refused before the input is read, so an empty body is enough to ask.
const UPDATE = { id: randomUUID() };

describe('contributor operations', () => {
	it('a contributor can search the library', async () => {
		const { db, createAnswer, setAnswerTranslation } = await modules();
		// A phrase of its own, so no other file's answer can be the one found.
		const phrase = `zephyrquill ${randomUUID().slice(0, 8)}`;
		const categoryId = await insertAnswerCategory(db, 'contrib-search');
		categories.push(categoryId);
		const seeded = await createAnswer(db, {
			slug: `contrib-${randomUUID().slice(0, 12)}`,
			categoryId,
			published: true
		});
		await setAnswerTranslation(db, seeded, 'en', {
			question: `Do you hold a ${phrase}?`,
			answer: 'Yes.'
		});

		const id = await person('contributor');
		const found = (await asConsole(id, 'answers.search', {
			question: `Do you hold a ${phrase}?`,
			locale: 'en'
		})) as { answerId: string }[];
		expect(found.map((candidate) => candidate.answerId)).toContain(seeded);
	});

	it('a contributor can report a gap', async () => {
		const { db, schema } = await modules();
		const id = await person('contributor');
		const question = `Do you hold a unicorn licence ${randomUUID()}?`;
		questions.push(question);

		const gap = (await asConsole(id, 'answers.report_gap', { locale: 'en', question })) as {
			id: string;
			count: number;
		};

		// No audit event: the operation writes none and the runner adds none.
		expect(gap.count).toBe(1);
		const rows = await db.select().from(schema.answerGap).where(eq(schema.answerGap.id, gap.id));
		expect(rows).toMatchObject([{ question, count: 1 }]);
	});

	it('a contributor cannot change an answer', async () => {
		const id = await person('contributor');
		await expect(asConsole(id, 'answers.update', UPDATE)).rejects.toMatchObject({
			code: 'forbidden'
		});
	});

	it("a contributor's agent sees only contributor tools", async () => {
		const sdk = await agentFor(await person('contributor'), 'contributor');
		const { tools } = await sdk.listTools();
		const names = tools.map((tool) => tool.name).sort();

		// The literal four, not a rule derived the way the implementation derives
		// it: an operation lowered to contributor by mistake must fail here.
		const { getOperation, toolName } = await modules();
		const four = ['answers.list', 'answers.get', 'answers.search', 'answers.report_gap'];
		expect(names).toEqual(four.map((name) => toolName(getOperation(name)!)).sort());

		const refused = await sdk.callTool({ name: 'answers_update', arguments: UPDATE });
		expect(refused.isError).toBe(true);
		expect(parsed(refused)).toMatchObject({ code: 'forbidden' });
		await sdk.close();
	});

	it('an approver demoted to contributor drops their agent with them', async () => {
		const { db, schema } = await modules();
		const id = await person('approver');
		const sdk = await agentFor(id, 'approver');
		await db
			.update(schema.staffUser)
			.set({ role: 'contributor' })
			.where(eq(schema.staffUser.id, id));

		const { tools } = await sdk.listTools();
		expect(tools.map((tool) => tool.name)).not.toContain('answers_update');
		const refused = await sdk.callTool({ name: 'answers_update', arguments: UPDATE });
		expect(parsed(refused)).toMatchObject({ code: 'forbidden' });
		await sdk.close();
	});

	it('an enterprise grant held by a contributor acts as a contributor', async () => {
		// Enterprise grants store consentedRole 'admin' and rely on lowerRole alone.
		const sdk = await agentFor(await person('contributor'), 'admin');

		const refused = await sdk.callTool({ name: 'answers_update', arguments: UPDATE });
		expect(parsed(refused)).toMatchObject({ code: 'forbidden' });
		const found = await sdk.callTool({
			name: 'answers_search',
			arguments: { question: 'Is data encrypted?', locale: 'en' }
		});
		expect(found.isError).toBeFalsy();
		await sdk.close();
	});
});
