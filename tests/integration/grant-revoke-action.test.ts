import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedGrant, seedInertGrant, seedRequester, seedStaff } from '../setup/fixtures';

/**
 * The grants list's revoke action. The audit log is append-only, so an event
 * written for a revocation that changed nothing — a double submit, a form from
 * a stale tab, an id that names no grant — is permanent and false.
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
	// The requester's grant cascades from it. `audit_event` is append-only and
	// is deliberately not swept.
	const { db, schema } = await modules();
	await db.delete(schema.requester).where(eq(schema.requester.id, requesterId));
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

/** From the grant's own page, which names the grant by its address. */
async function revokeFromPage(grantId: string) {
	const { actions } = await import('../../src/routes/(admin)/admin/grants/[id=uuid]/+page.server');
	return (actions.revoke as (event: unknown) => Promise<unknown>)(
		fakeRequestEvent({ params: { id: grantId }, locals: { staff: { id: staffId } } as never })
	);
}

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

		// The same form again: a double submit, or a tab from before.
		await revoke(grantId);
		expect(await revokedEvents(grantId)).toHaveLength(1);
	});

	it('ends a grant whose term has not begun, from either page', async () => {
		const { db, schema } = await modules();
		for (const end of [revoke, revokeFromPage]) {
			const grantId = await seedInertGrant(db, { requesterId, requires: [] });
			await end(grantId);
			const [row] = await db
				.select()
				.from(schema.accessGrant)
				.where(eq(schema.accessGrant.id, grantId));
			expect(row!.revokedAt).toBeInstanceOf(Date);
			expect(row!.expiresAt).toBeNull();
			expect(await revokedEvents(grantId)).toHaveLength(1);
		}
	});

	it('leaves a grant that already ended as it ended', async () => {
		const { db, schema } = await modules();
		const expired = await seedGrant(db, { requesterId, expiresAt: new Date(Date.now() - 1000) });
		const closed = await seedInertGrant(db, { requesterId, requires: [], dueInDays: -1 });
		await db
			.update(schema.accessGrant)
			.set({ closedAt: new Date() })
			.where(eq(schema.accessGrant.id, closed));

		for (const grantId of [expired, closed]) {
			await revoke(grantId);
			const [row] = await db
				.select()
				.from(schema.accessGrant)
				.where(eq(schema.accessGrant.id, grantId));
			expect(row!.revokedAt).toBeNull();
			expect(await revokedEvents(grantId)).toHaveLength(0);
		}
	});

	it('records nothing for an id that names no grant', async () => {
		const missing = randomUUID();

		// The answer arrives before its absence is asserted.
		await expect(revoke(missing)).resolves.toBeDefined();
		expect(await revokedEvents(missing)).toHaveLength(0);
	});
});
