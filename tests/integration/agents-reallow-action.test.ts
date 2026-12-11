import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

/**
 * The Agents page's "Allow again". A revocation by an admin, by SCIM or by a
 * refused sign-in is an admin's to lift; a person may lift only one they made
 * themselves. The rule is checked in the action and again in `reallowGrant`.
 */
const ISSUER = 'https://identity.anthropic.com/issuers/reallow';

beforeAll(() => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		MCP_ENABLED: 'true'
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const grants = await import('../../src/lib/server/oauth/grants');
	return { db: getDb(), schema, grants };
}

const staff: string[] = [];
const clients: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	if (clients.length > 0) {
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.clientId, clients));
		await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.id, clients));
	}
	if (staff.length > 0)
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
});

async function staffMember(role: 'admin' | 'approver') {
	const { db, schema } = await modules();
	const id = await seedStaff(db);
	staff.push(id);
	await db.update(schema.staffUser).set({ role }).where(eq(schema.staffUser.id, id));
	return { id, role };
}

/** A revoked issuer grant of `owner`'s, revoked by `by` (null: the system). */
async function revokedGrant(owner: string, by: string | null) {
	const { db, schema, grants } = await modules();
	const url = `https://agent.example/client.json?${randomUUID()}`;
	const [client] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl: url,
			host: 'claude.ai',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning();
	clients.push(client!.id);
	const [grant] = await db
		.insert(schema.oauthGrant)
		.values({
			staffUserId: owner,
			clientId: client!.id,
			clientHost: 'claude.ai',
			resource: 'https://trust.example.com/mcp',
			consentedRole: 'admin',
			issuer: ISSUER
		})
		.returning();
	await grants.revokeGrant(db, {
		grantId: grant!.id,
		byStaffId: by,
		reason: by ? undefined : 'scim_deactivated'
	});
	return grant!.id;
}

async function reallow(as: { id: string; role: string }, grantId: string) {
	const { actions } = await import('../../src/routes/(admin)/admin/agents/+page.server');
	const form = new FormData();
	form.set('grantId', grantId);
	const event = fakeRequestEvent({ params: {}, locals: { staff: as } as never });
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	try {
		return await (actions.reallow as (event: unknown) => Promise<unknown>)({ ...event, request });
	} catch (thrown) {
		return thrown as { status: number };
	}
}

async function state(grantId: string) {
	const { db, schema } = await modules();
	const [row] = await db.select().from(schema.oauthGrant).where(eq(schema.oauthGrant.id, grantId));
	const events = await db
		.select()
		.from(schema.auditEvent)
		.where(
			and(
				eq(schema.auditEvent.action, 'oauth_grant.reallowed'),
				eq(schema.auditEvent.subjectId, grantId)
			)
		);
	return { reallowedAt: row!.reallowedAt, events: events.length };
}

describe('allowing a revoked grant again', () => {
	it('an approver cannot lift an admin’s revocation of their grant', async () => {
		const approver = await staffMember('approver');
		const admin = await staffMember('admin');
		const grantId = await revokedGrant(approver.id, admin.id);

		expect(await reallow(approver, grantId)).toMatchObject({ status: 403 });
		expect(await state(grantId)).toEqual({ reallowedAt: null, events: 0 });
	});

	it('an approver cannot lift a revocation the system made', async () => {
		const approver = await staffMember('approver');
		const grantId = await revokedGrant(approver.id, null);

		expect(await reallow(approver, grantId)).toMatchObject({ status: 403 });
		expect(await state(grantId)).toEqual({ reallowedAt: null, events: 0 });
	});

	it('an approver can lift their own revocation', async () => {
		const approver = await staffMember('approver');
		const grantId = await revokedGrant(approver.id, approver.id);

		expect(await reallow(approver, grantId)).toEqual({ saved: true });
		const after = await state(grantId);
		expect(after.reallowedAt).not.toBeNull();
		expect(after.events).toBe(1);
	});

	it('an admin can lift any revocation', async () => {
		const approver = await staffMember('approver');
		const admin = await staffMember('admin');
		for (const by of [null, approver.id, admin.id]) {
			const grantId = await revokedGrant(approver.id, by);
			expect(await reallow(admin, grantId)).toEqual({ saved: true });
			expect((await state(grantId)).events).toBe(1);
		}
	});

	it('the page lists a block the person cannot lift, and says which', async () => {
		const approver = await staffMember('approver');
		const admin = await staffMember('admin');
		// Each on its own client, so each is a block of its own.
		const theirs = await revokedGrant(approver.id, approver.id);
		const admins = await revokedGrant(approver.id, admin.id);
		const { load } = await import('../../src/routes/(admin)/admin/agents/+page.server');

		const data = (await (load as (event: unknown) => Promise<unknown>)(
			fakeRequestEvent({ params: {}, locals: { staff: approver } as never })
		)) as { blocked: { id: string; reallowable: boolean }[] };
		const byId = Object.fromEntries(data.blocked.map((row) => [row.id, row.reallowable]));
		expect(byId).toEqual({ [theirs]: true, [admins]: false });
	});
});
