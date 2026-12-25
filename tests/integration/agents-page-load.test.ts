import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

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
		// The page answers 404 while both agent switches are off.
		MCP_ENABLED: 'true',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'agents-page-load-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { createPendingAction } = await import('../../src/lib/server/ops/pending-create');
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

type Pending = {
	id: string;
	translations: { locale: string; field: string; text: string }[] | null;
};

async function load(): Promise<{ pending: Pending[] }> {
	const { load } = await import('../../src/routes/(admin)/admin/agents/+page.server');
	return (await (load as (event: unknown) => Promise<unknown>)({
		locals: { staff: { id: staffId, role: 'approver' } }
	})) as { pending: Pending[] };
}

it('returns the proposed text per locale for a pending set_translations, and for nothing else', async () => {
	const { db, createPendingAction } = await modules();
	const markup = '# MFA\n\n<script>alert(1)</script>';
	const setTranslations = await createPendingAction(db, {
		grantId,
		operation: 'controls.set_translations',
		input: {
			id: randomUUID(),
			expectedUpdatedAt: new Date().toISOString(),
			translations: { en: { title: markup, description: '  ' } }
		},
		description: 'Change the texts of the control mfa'
	});
	const publish = await createPendingAction(db, {
		grantId,
		operation: 'agreements.publish_version',
		input: { versionId: randomUUID(), expectedUpdatedAt: new Date().toISOString() },
		description: 'Publish version 1 of the agreement nda'
	});

	const { pending } = await load();

	expect(pending.find((action) => action.id === setTranslations)?.translations).toEqual([
		{ locale: 'en', field: 'title', text: markup }
	]);
	expect(pending.find((action) => action.id === publish)?.translations).toBeNull();
});
