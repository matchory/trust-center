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

const CLAIM = { claimed: 'admin', scim: null } as const;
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

/** The secret before the staff row it names as `created_by`. */
afterAll(async () => {
	if (scimIds.length > 0) await db.delete(scimUser).where(inArray(scimUser.id, scimIds));
	// A grant names its person and its client, neither with a cascade.
	await db.delete(oauthGrant).where(inArray(oauthGrant.staffUserId, staffIds));
	if (clientIds.length > 0) await db.delete(oauthClient).where(inArray(oauthClient.id, clientIds));
	await db.delete(scimSecret).where(eq(scimSecret.id, actor.secretId));
	await db.delete(staffUser).where(inArray(staffUser.id, staffIds));
	await close();
});

async function staff(username?: string) {
	const sub = `scim-${randomUUID()}`;
	const user = await upsertStaffUser(db, {
		oidcSub: sub,
		email: `${sub}@acme.example`,
		name: 'Staff',
		role: 'admin'
	});
	staffIds.push(user.id);
	if (username !== undefined) await reconcileLogin(db, user.id, username, CLAIM);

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

	it('ends the staff member’s agent connections, and a reactivation revives none', async () => {
		const name = uniqueName();
		const record = await provision(name);
		const member = await staff(name);
		const grantId = await connectAgent(member.id);

		await deactivate(record.id);

		const ended = await grantState(grantId);
		expect(ended.revokedAt).not.toBeNull();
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
		await db.update(scimUser).set({ staffUserId: member.id }).where(eq(scimUser.id, other.id));
		const record = await provision(name);

		await deactivate(record.id);

		expect(await validateStaffSession(db, member.token)).not.toBeNull();
	});
});

describe('a deactivation that reaches no staff member', () => {
	const unmatched = (recordId: string) =>
		db
			.select({
				action: auditEvent.action,
				actorType: auditEvent.actorType,
				actorId: auditEvent.actorId,
				meta: auditEvent.meta
			})
			.from(auditEvent)
			.where(and(eq(auditEvent.subjectType, 'scim_user'), eq(auditEvent.subjectId, recordId)));

	it('is recorded once per deactivation, with the name the IdP sent', async () => {
		const name = uniqueName();
		const record = await provision(name);
		expect(await unmatched(record.id)).toEqual([]);

		const event = {
			action: 'scim_user.deactivation_unmatched',
			actorType: 'scim',
			actorId: actor.secretId,
			meta: { userName: name }
		};
		expect((await deactivate(record.id)).active).toBe(false);
		await deactivate(record.id);
		expect(await unmatched(record.id)).toEqual([event]);

		await reactivate(record.id);
		await deactivate(record.id);
		expect(await unmatched(record.id)).toEqual([event, event]);
	});

	it('is recorded for a record that arrives inactive', async () => {
		const record = await provision(uniqueName(), false);

		expect(await unmatched(record.id)).toHaveLength(1);
	});

	it('is not recorded where a staff member matches', async () => {
		const name = uniqueName();
		await staff(name);
		const record = await provision(name);
		await deactivate(record.id);

		expect(await unmatched(record.id)).toEqual([]);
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
		expect(await validateStaffSession(db, member.token)).toBeNull();
		expect((await eventsFor(member.id)).map((event) => event.action)).toEqual([
			'staff.disabled',
			'staff.enabled'
		]);
	});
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

describe('a rename', () => {
	const send = (id: string, userName: string, active: boolean) =>
		replaceScimUser(db, id, { userName, externalId: null, displayName: null, active }, actor);
	async function disabled(staffId: string) {
		const [row] = await db.select().from(staffUser).where(eq(staffUser.id, staffId));
		return row!.disabledAt !== null;
	}

	it('while deactivated keeps hold of somebody reached by name only', async () => {
		const name = uniqueName();
		const member = await staff(name);
		const record = await provision(name);
		const renamed = uniqueName();

		await deactivate(record.id);
		await send(record.id, renamed, false);
		expect(await disabled(member.id)).toBe(true);
		await reactivate(record.id);

		expect(await disabled(member.id)).toBe(false);
		expect((await eventsFor(member.id)).map((event) => event.action)).toEqual([
			'staff.disabled',
			'staff.enabled'
		]);
		expect(await reconcileLogin(db, member.id, renamed, CLAIM)).toMatchObject({
			verdict: 'allowed'
		});
	});

	it('keeps hold of every staff member who has the name', async () => {
		const name = uniqueName();
		const members = [await staff(name), await staff(name.toUpperCase())];
		const record = await provision(name, false);
		const states = () => Promise.all(members.map((member) => disabled(member.id)));
		expect(await states()).toEqual([true, true]);

		await send(record.id, uniqueName(), false);
		await reactivate(record.id);

		expect(await states()).toEqual([false, false]);
	});

	it('that deactivates in the same request ends the access of somebody reached by name', async () => {
		const name = uniqueName();
		const member = await staff(name);
		const record = await provision(name);

		await send(record.id, uniqueName(), false);

		expect(await disabled(member.id)).toBe(true);
		expect(await validateStaffSession(db, member.token)).toBeNull();
	});

	it('leaves nobody behind for the next record with the old name', async () => {
		const name = uniqueName();
		const member = await staff(name);
		const record = await provision(name);
		await deactivate(record.id);
		await send(record.id, uniqueName(), false);

		const successor = await provision(name);
		expect(await disabled(member.id)).toBe(true);

		await reactivate(record.id);
		await deactivate(successor.id);
		expect(await disabled(member.id)).toBe(false);
	});

	it('does not take along a staff member linked to another record', async () => {
		const name = uniqueName();
		const other = await provision(uniqueName());
		const member = await staff(name);
		await db.update(scimUser).set({ staffUserId: member.id }).where(eq(scimUser.id, other.id));
		const record = await provision(name);

		await send(record.id, uniqueName(), false);
		await db.update(scimUser).set({ staffUserId: null }).where(eq(scimUser.id, other.id));
		await deactivate(record.id);

		expect(await disabled(member.id)).toBe(false);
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
		expect(await reconcileLogin(db, member.id, uniqueName(), CLAIM)).toMatchObject({
			verdict: 'allowed'
		});

		const name = uniqueName();
		const record = await provision(name);
		expect(await reconcileLogin(db, member.id, name, CLAIM)).toMatchObject({ verdict: 'allowed' });

		const [row] = await db.select().from(scimUser).where(eq(scimUser.id, record.id));
		expect(row?.staffUserId).toBe(member.id);
	});

	it('refuses a login whose record is inactive', async () => {
		const name = uniqueName();
		await provision(name, false);
		const member = await staff();

		expect(await reconcileLogin(db, member.id, name, CLAIM)).toMatchObject({
			verdict: 'scim_inactive'
		});
	});

	it('refuses a login without a sign-in name once any record exists', async () => {
		await provision(uniqueName());
		const member = await staff();

		expect(await reconcileLogin(db, member.id, null, CLAIM)).toMatchObject({
			verdict: 'missing_username'
		});
	});
});
