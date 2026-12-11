import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * Confirming an agent's request is the first thing the console's agents page
 * does with the operations, and that page imports nothing else that would
 * register them. This file imports only `ops/pending` — no `ops/index`, which
 * every other operations test loads — so a confirmation that depended on
 * somebody else having registered the operations fails here. It did, in the
 * built server, before `pending.ts` took its lookup from the index.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-pending-registry-'))
	});
});

const cleanup: (() => Promise<unknown>)[] = [];

afterAll(async () => {
	for (const step of cleanup.reverse()) await step();
});

it('confirms a real controls.update with only ops/pending loaded', async () => {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { createControl, createControlGroup } =
		await import('../../src/lib/server/content/controls');
	const { createPendingAction, confirmPendingAction } =
		await import('../../src/lib/server/ops/pending');
	const db = getDb();

	const staffId = await seedStaff(db);
	cleanup.push(() => db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId)));
	const suffix = randomUUID().slice(0, 8);
	const groupId = await createControlGroup(db, { slug: `registry-${suffix}` });
	cleanup.push(() => db.delete(schema.controlGroup).where(eq(schema.controlGroup.id, groupId)));
	const controlId = await createControl(db, { slug: `registry-${suffix}`, groupId });
	cleanup.push(() => db.delete(schema.control).where(eq(schema.control.id, controlId)));
	const [client] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl: `https://registry-${suffix}.example/c.json`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning();
	cleanup.push(() => db.delete(schema.oauthClient).where(eq(schema.oauthClient.id, client!.id)));
	const [grant] = await db
		.insert(schema.oauthGrant)
		.values({
			staffUserId: staffId,
			clientId: client!.id,
			clientHost: 'agent.example',
			resource: 'x',
			consentedRole: 'admin'
		})
		.returning();
	cleanup.push(() => db.delete(schema.oauthGrant).where(eq(schema.oauthGrant.id, grant!.id)));
	cleanup.push(() =>
		db.delete(schema.pendingAction).where(eq(schema.pendingAction.grantId, grant!.id))
	);

	const [row] = await db.select().from(schema.control).where(eq(schema.control.id, controlId));
	const pendingId = await createPendingAction(db, {
		grantId: grant!.id,
		operation: 'controls.update',
		input: {
			id: controlId,
			expectedUpdatedAt: row!.updatedAt.toISOString(),
			slug: row!.slug,
			groupId,
			status: row!.status,
			position: row!.position,
			published: true,
			evidence: []
		},
		description: 'Publish it'
	});

	const result = await confirmPendingAction(db, { id: pendingId, staffId, via: 'console' });

	expect(result).toEqual({ outcome: 'confirmed' });
	const [after] = await db.select().from(schema.control).where(eq(schema.control.id, controlId));
	expect(after!.published).toBe(true);
});
