import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	scimSecret,
	auditEvent,
	oauthClient,
	oauthGrant,
	scimUser,
	staffUser
} from '../../src/lib/server/db/schema';
import { createScimSecret } from '../../src/lib/server/scim/secret';
import {
	createStaffSession,
	upsertStaffUser,
	validateStaffSession
} from '../../src/lib/server/auth/session';
import { createGrant } from '../../src/lib/server/oauth/grants';
import { ScimError } from '../../src/lib/server/scim/protocol';
import {
	createScimUser,
	patchScimUser,
	reconcileLogin,
	replaceScimUser,
	type ScimActor
} from '../../src/lib/server/scim/users';

let db: Db;
let close: () => Promise<void>;
let actor: ScimActor;
let minter: string;

const staffIds: string[] = [];
const scimIds: string[] = [];
const clientIds: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));

	minter = (await staff()).id;
	const created = await createScimSecret(db, { staffId: minter });
	if (created === 'limit') throw new Error('another file left two live SCIM secrets');
	actor = { secretId: created.id };
});

/**
 * Scoped to what this file created. The secret goes before the staff row it
 * names as `created_by`; `scim_user` sets its link to null on its own, and
 * `staff_session` cascades. Audit rows stay — the log forbids DELETE — and
 * every assertion below is scoped to a subject id this file created.
 */
afterAll(async () => {
	if (scimIds.length > 0) await db.delete(scimUser).where(inArray(scimUser.id, scimIds));
	// A grant names its person and its client, neither with a cascade.
	await db.delete(oauthGrant).where(inArray(oauthGrant.staffUserId, staffIds));
	if (clientIds.length > 0) await db.delete(oauthClient).where(inArray(oauthClient.id, clientIds));
	await db.delete(scimSecret).where(eq(scimSecret.id, actor.secretId));
	await db.delete(staffUser).where(inArray(staffUser.id, staffIds));
	await close();
});

/** A staff member who has signed in, with the sign-in name SCIM will use. */
async function staff(username?: string) {
	const sub = `scim-${randomUUID()}`;
	const user = await upsertStaffUser(db, {
		oidcSub: sub,
		email: `${sub}@acme.example`,
		name: 'Staff',
		role: 'admin'
	});
	staffIds.push(user.id);
	if (username !== undefined) await reconcileLogin(db, user.id, username);

	const { token } = await createStaffSession(db, { staffUserId: user.id, ttlHours: 1 });
	return { id: user.id, token };
}

async function provision(userName: string, active = true) {
	const row = await createScimUser(
		db,
		{ userName, externalId: null, displayName: null, active },
		actor
	);
	scimIds.push(row.id);
	return row;
}

const deactivate = (id: string) =>
	patchScimUser(db, id, { Operations: [{ op: 'Replace', path: 'active', value: 'False' }] }, actor);
const reactivate = (id: string) =>
	patchScimUser(db, id, { Operations: [{ op: 'Replace', path: 'active', value: 'True' }] }, actor);

async function eventsFor(staffId: string) {
	return db
		.select({
			action: auditEvent.action,
			actorType: auditEvent.actorType,
			actorId: auditEvent.actorId,
			meta: auditEvent.meta
		})
		.from(auditEvent)
		.where(and(eq(auditEvent.subjectType, 'staff'), eq(auditEvent.subjectId, staffId)))
		.orderBy(auditEvent.seq);
}

const uniqueName = () => `${randomUUID()}@acme.example`;

/** An agent the staff member connected. */
async function connectAgent(staffId: string): Promise<string> {
	const [client] = await db
		.insert(oauthClient)
		.values({
			clientIdUrl: `https://agent.example/client.json?${randomUUID()}`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning();
	clientIds.push(client!.id);
	return createGrant(db, {
		staffId,
		clientId: client!.id,
		clientHost: 'agent.example',
		resource: 'https://trust.example.com/mcp',
		consentedRole: 'admin'
	});
}

async function grantState(grantId: string) {
	const [row] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, grantId));
	const events = await db
		.select({ actorType: auditEvent.actorType, actorId: auditEvent.actorId, meta: auditEvent.meta })
		.from(auditEvent)
		.where(and(eq(auditEvent.action, 'oauth_grant.revoked'), eq(auditEvent.subjectId, grantId)));
	return { revokedAt: row!.revokedAt, events };
}

describe('deactivation', () => {
	it('ends a linked staff member’s live session on the next request', async () => {
		const name = uniqueName();
		const record = await provision(name);
		const member = await staff(name);
		expect(await validateStaffSession(db, member.token)).not.toBeNull();

		await deactivate(record.id);

		expect(await validateStaffSession(db, member.token)).toBeNull();
		expect(await eventsFor(member.id)).toEqual([
			{
				action: 'staff.disabled',
				actorType: 'scim',
				actorId: actor.secretId,
				meta: { reason: 'scim_deactivated' }
			}
		]);
	});

	/**
	 * The case the username half of `governedStaff` exists for: a person who
	 * signed in before their SCIM record was created was never linked to it,
	 * and deactivating them must still reach the row.
	 */
	it('reaches a staff member who signed in before the record existed', async () => {
		const name = uniqueName();
		const member = await staff(name);
		const record = await provision(name);

		await deactivate(record.id);

		expect(await validateStaffSession(db, member.token)).toBeNull();
	});

	it('matches the sign-in name case-insensitively', async () => {
		const name = uniqueName();
		const member = await staff(name.toUpperCase());
		const record = await provision(name);

		await deactivate(record.id);

		expect(await validateStaffSession(db, member.token)).toBeNull();
	});

	it('writes one event however often the IdP re-sends the same state', async () => {
		const name = uniqueName();
		const record = await provision(name);
		const member = await staff(name);

		await deactivate(record.id);
		await deactivate(record.id);
		await replaceScimUser(
			db,
			record.id,
			{ userName: name, externalId: null, displayName: null, active: false },
			actor
		);

		expect((await eventsFor(member.id)).map((event) => event.action)).toEqual(['staff.disabled']);
	});

	// `disabled_at` already stops the agent's next call; the grant ends too, so
	// that letting the person back in does not bring their agents back with them.
	it('ends the staff member’s agent connections, and a reactivation revives none', async () => {
		const name = uniqueName();
		const record = await provision(name);
		const member = await staff(name);
		const grantId = await connectAgent(member.id);

		await deactivate(record.id);

		const ended = await grantState(grantId);
		expect(ended.revokedAt).not.toBeNull();
		// The token that deactivated the person ended their agents, as it is the
		// actor of the `staff.disabled` event beside it.
		expect(ended.events).toEqual([
			{
				actorType: 'scim',
				actorId: actor.secretId,
				meta: {
					clientHost: 'agent.example',
					resource: 'https://trust.example.com/mcp',
					reason: 'scim_deactivated'
				}
			}
		]);

		await reactivate(record.id);

		expect((await grantState(grantId)).revokedAt).toEqual(ended.revokedAt);
	});

	it('leaves alone a row another record has claimed', async () => {
		const name = uniqueName();
		const other = await provision(uniqueName());
		const member = await staff(name);
		// Linked to `other`, as a rename since the last login would leave it.
		await db.update(scimUser).set({ staffUserId: member.id }).where(eq(scimUser.id, other.id));
		const record = await provision(name);

		await deactivate(record.id);

		expect(await validateStaffSession(db, member.token)).not.toBeNull();
	});
});

describe('reactivation', () => {
	it('re-enables the row and leaves its old sessions revoked', async () => {
		const name = uniqueName();
		const record = await provision(name);
		const member = await staff(name);

		await deactivate(record.id);
		await reactivate(record.id);

		const [row] = await db.select().from(staffUser).where(eq(staffUser.id, member.id));
		expect(row?.disabledAt).toBeNull();
		// Revoked, not merely refused while disabled: a session must not come back
		// to life because the person was let back in.
		expect(await validateStaffSession(db, member.token)).toBeNull();
		expect((await eventsFor(member.id)).map((event) => event.action)).toEqual([
			'staff.disabled',
			'staff.enabled'
		]);
	});
	/**
	 * A sign-in that passed `reconcileLogin` just before a deactivation
	 * committed mints its session after that deactivation's revoke. Refused
	 * while the row is disabled, it must not validate again once the record is
	 * reactivated.
	 */
	it('revokes a session minted in a race with the deactivation', async () => {
		const name = uniqueName();
		const record = await provision(name);
		const member = await staff(name);

		await deactivate(record.id);
		const { token: raced } = await createStaffSession(db, { staffUserId: member.id, ttlHours: 1 });
		await reactivate(record.id);

		expect(await validateStaffSession(db, raced)).toBeNull();
	});

	it('leaves live sessions alone when the IdP re-sends active', async () => {
		const name = uniqueName();
		const record = await provision(name);
		const member = await staff(name);

		await reactivate(record.id);

		expect(await validateStaffSession(db, member.token)).not.toBeNull();
	});
});

describe('a record that does not exist', () => {
	it('answers 404 to an update', async () => {
		await expect(deactivate(randomUUID())).rejects.toMatchObject({ status: 404 });
	});
});

describe('userName uniqueness', () => {
	it('refuses a second record differing only in case', async () => {
		const name = uniqueName();
		await provision(name);

		const second = provision(name.toUpperCase());
		await expect(second).rejects.toBeInstanceOf(ScimError);
		await expect(second).rejects.toMatchObject({ status: 409, scimType: 'uniqueness' });
	});
});

describe('reconcileLogin', () => {
	it('allows a login no record names, and links one a record does', async () => {
		const member = await staff();
		expect(await reconcileLogin(db, member.id, uniqueName())).toBe('allowed');

		const name = uniqueName();
		const record = await provision(name);
		expect(await reconcileLogin(db, member.id, name)).toBe('allowed');

		const [row] = await db.select().from(scimUser).where(eq(scimUser.id, record.id));
		expect(row?.staffUserId).toBe(member.id);
	});

	it('refuses a login whose record is inactive', async () => {
		const name = uniqueName();
		await provision(name, false);
		const member = await staff();

		expect(await reconcileLogin(db, member.id, name)).toBe('scim_inactive');
	});

	/**
	 * Fail closed: once SCIM is in use, a login carrying no sign-in name could
	 * never be reached by a deactivation. This file always has records by now.
	 */
	it('refuses a login without a sign-in name once any record exists', async () => {
		await provision(uniqueName());
		const member = await staff();

		expect(await reconcileLogin(db, member.id, null)).toBe('missing_username');
	});
});
