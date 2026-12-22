import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The Agents page puts the text a pending `agreements.set_body` would write in
 * front of the person deciding it: the description names the version, and
 * what requesters would sign is the text itself.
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
		// The page is the agent surface's: with both switches off it answers 404.
		MCP_ENABLED: 'true',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'agents-page-load-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { createPendingAction } = await import('../../src/lib/server/ops/pending');
	return { db: getDb(), schema, createPendingAction };
}

let staffId: string;
let grantId: string;
let clientId: string;

beforeAll(async () => {
	const { db, schema } = await modules();
	staffId = await seedStaff(db);
	const [client] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl: `https://agent-${randomUUID()}.example/client.json`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning({ id: schema.oauthClient.id });
	clientId = client!.id;
	const [grant] = await db
		.insert(schema.oauthGrant)
		.values({
			staffUserId: staffId,
			clientId,
			clientHost: 'agent.example',
			resource: 'https://trust.example.com/mcp',
			consentedRole: 'approver'
		})
		.returning({ id: schema.oauthGrant.id });
	grantId = grant!.id;
});

afterAll(async () => {
	const { db, schema } = await modules();
	await db.delete(schema.pendingAction).where(eq(schema.pendingAction.grantId, grantId));
	await db.delete(schema.oauthGrant).where(eq(schema.oauthGrant.id, grantId));
	await db.delete(schema.oauthClient).where(eq(schema.oauthClient.id, clientId));
	await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, [staffId]));
});

type Pending = { id: string; bodies: { locale: string; body: string }[] | null };

async function load(): Promise<{ pending: Pending[] }> {
	const { load } = await import('../../src/routes/(admin)/admin/agents/+page.server');
	return (await (load as (event: unknown) => Promise<unknown>)({
		locals: { staff: { id: staffId, role: 'approver' } }
	})) as { pending: Pending[] };
}

it('returns the proposed text per locale for a pending set_body, and for nothing else', async () => {
	const { db, createPendingAction } = await modules();
	const markup = '# NDA\n\n<script>alert(1)</script>';
	const setBody = await createPendingAction(db, {
		grantId,
		operation: 'agreements.set_body',
		// As the operation parsed it: an empty locale is one it leaves unchanged.
		input: {
			versionId: randomUUID(),
			expectedUpdatedAt: new Date().toISOString(),
			bodies: { en: markup, de: '  ' }
		},
		description: 'Change the text of version 1 of the agreement nda'
	});
	const publish = await createPendingAction(db, {
		grantId,
		operation: 'agreements.publish_version',
		input: { versionId: randomUUID(), expectedUpdatedAt: new Date().toISOString() },
		description: 'Publish version 1 of the agreement nda'
	});

	const { pending } = await load();

	expect(pending.find((action) => action.id === setBody)?.bodies).toEqual([
		{ locale: 'en', body: markup }
	]);
	expect(pending.find((action) => action.id === publish)?.bodies).toBeNull();
});
