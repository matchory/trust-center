import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedGrant, seedRequester, seedStaff } from '../setup/fixtures';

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'grant-revoke-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	return { db: getDb(), schema };
}

let staffId: string;
let requesterId: string;

beforeAll(async () => {
	const { db } = await modules();
	staffId = await seedStaff(db);
	requesterId = await seedRequester(db);
});

afterAll(async () => {
	const { db, schema } = await modules();
	await db.delete(schema.requester).where(eq(schema.requester.id, requesterId));
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

async function revoke(grantId: string) {
	const { actions } = await import('../../src/routes/(admin)/admin/grants/+page.server');
	const form = new FormData();
	form.set('grantId', grantId);

	const event = fakeRequestEvent({ params: {}, locals: { staff: { id: staffId } } as never });
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	return (actions.revoke as (event: unknown) => Promise<unknown>)({ ...event, request });
}

async function revokedEvents(grantId: string) {
	const { db, schema } = await modules();
	return db
		.select({ id: schema.auditEvent.id })
		.from(schema.auditEvent)
		.where(
			and(
				eq(schema.auditEvent.subjectId, grantId),
				eq(schema.auditEvent.action, 'access_grant.revoked')
			)
		);
}

describe('revoking a grant', () => {
	it('records the revocation once, however often the form arrives', async () => {
		const { db, schema } = await modules();
		const grantId = await seedGrant(db, { requesterId });

		await revoke(grantId);
		const [first] = await db
			.select({ revokedAt: schema.accessGrant.revokedAt })
			.from(schema.accessGrant)
			.where(eq(schema.accessGrant.id, grantId));
		expect(first!.revokedAt).toBeInstanceOf(Date);
		expect(await revokedEvents(grantId)).toHaveLength(1);

		await revoke(grantId);
		expect(await revokedEvents(grantId)).toHaveLength(1);
	});

	it('records nothing for an id that names no grant', async () => {
		const missing = randomUUID();

		await expect(revoke(missing)).resolves.toBeDefined();
		expect(await revokedEvents(missing)).toHaveLength(0);
	});
});
