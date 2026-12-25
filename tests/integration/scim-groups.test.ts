import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { StaffRole } from '../../src/lib/server/auth/roles';
import {
	createStaffSession,
	recordStaffLogin,
	upsertStaffUser,
	validateStaffSession
} from '../../src/lib/server/auth/session';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	oauthClient,
	oauthGrant,
	oauthToken,
	scimGroup,
	scimSecret,
	scimUser,
	staffUser
} from '../../src/lib/server/db/schema';
import { approveAuthorization } from '../../src/lib/server/oauth/authorize';
import { createGrant } from '../../src/lib/server/oauth/grants';
import {
	createScimGroup,
	deleteScimGroup,
	getScimGroup,
	listScimGroups,
	patchScimGroup,
	replaceScimGroup
} from '../../src/lib/server/scim/groups';
import { createScimSecret } from '../../src/lib/server/scim/secret';
import {
	createScimUser,
	reconcileLogin,
	replaceScimUser,
	type ScimActor
} from '../../src/lib/server/scim/users';

const GROUPS = { admin: 'admins', approver: 'approvers-id', contributor: 'contributors' };
const SCIM = { groups: GROUPS, claimsSince: 'infinity' };

let db: Db;
let close: () => Promise<void>;
let actor: ScimActor;

const staffIds: string[] = [];
const scimIds: string[] = [];
const clientIds: string[] = [];
const groupIds: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	const created = await createScimSecret(db, { staffId: await staff('admin') });
	if (created === 'limit') throw new Error('another file left two live SCIM secrets');
	actor = { secretId: created.id };
});

afterEach(async () => {
	if (groupIds.length > 0) await db.delete(scimGroup).where(inArray(scimGroup.id, groupIds));
	groupIds.length = 0;
});

afterAll(async () => {
	if (scimIds.length > 0) await db.delete(scimUser).where(inArray(scimUser.id, scimIds));
	const grants = db
		.select({ id: oauthGrant.id })
		.from(oauthGrant)
		.where(inArray(oauthGrant.staffUserId, staffIds));
	await db.delete(oauthToken).where(inArray(oauthToken.grantId, grants));
	await db.delete(oauthGrant).where(inArray(oauthGrant.staffUserId, staffIds));
	if (clientIds.length > 0) await db.delete(oauthClient).where(inArray(oauthClient.id, clientIds));
	await db.delete(scimSecret).where(eq(scimSecret.id, actor.secretId));
	await db.delete(staffUser).where(inArray(staffUser.id, staffIds));
	await close();
});

async function staff(role: StaffRole): Promise<string> {
	const sub = `scim-group-${randomUUID()}`;
	const user = await upsertStaffUser(db, {
		oidcSub: sub,
		email: `${sub}@acme.example`,
		name: 'Staff',
		role
	});
	staffIds.push(user.id);
	return user.id;
}

async function provision(userName = `${randomUUID()}@acme.example`) {
	const row = await createScimUser(
		db,
		{ userName, externalId: null, displayName: null, active: true },
		actor
	);
	scimIds.push(row.id);
	return { scimId: row.id, userName };
}

async function person(role: StaffRole) {
	const { scimId, userName } = await provision();
	const id = await staff(role);
	await reconcileLogin(db, id, userName, { claimed: role, scim: null });
	const { token } = await createStaffSession(db, { staffUserId: id, ttlHours: 1 });
	return { id, scimId, userName, token };
}

async function group(
	displayName: string,
	members: string[] = [],
	externalId: string | null = null
) {
	const row = await createScimGroup(
		db,
		{ displayName, externalId, members: new Set(members) },
		actor,
		GROUPS
	);
	groupIds.push(row.id);
	return row.id;
}

/** Every configured group, so that SCIM decides. */
async function allGroups(members: {
	admin?: string[];
	approver?: string[];
	contributor?: string[];
}) {
	const { scimId } = await provision();
	return {
		contributor: await group('contributors', members.contributor),
		approver: await group('Approvers', members.approver, 'approvers-id'),
		admin: await group('admins', [scimId, ...(members.admin ?? [])])
	};
}

const patch = (id: string, ...Operations: unknown[]) =>
	patchScimGroup(db, id, { Operations }, actor, GROUPS);
const add = (id: string, member: string) =>
	patch(id, { op: 'add', path: 'members', value: [{ value: member }] });
const remove = (id: string, member: string) =>
	patch(id, { op: 'remove', path: `members[value eq "${member}"]` });

async function roleOf(id: string) {
	const [row] = await db.select().from(staffUser).where(eq(staffUser.id, id));
	return row!.role;
}

const signedIn = async (token: string) => (await validateStaffSession(db, token)) !== null;

async function lastEvent(staffId: string) {
	const [row] = await db
		.select({
			action: auditEvent.action,
			actorType: auditEvent.actorType,
			actorId: auditEvent.actorId,
			meta: auditEvent.meta
		})
		.from(auditEvent)
		.where(and(eq(auditEvent.subjectType, 'staff'), eq(auditEvent.subjectId, staffId)))
		.orderBy(desc(auditEvent.seq))
		.limit(1);
	return row;
}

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

describe('a change of groups', () => {
	it('changes the role at once, keeps the session and records both roles', async () => {
		const who = await person('approver');
		const groups = await allGroups({ approver: [who.scimId] });

		await add(groups.admin, who.scimId);

		expect(await roleOf(who.id)).toBe('admin');
		expect(await signedIn(who.token)).toBe(true);
		expect(await lastEvent(who.id)).toEqual({
			action: 'staff.role_changed',
			actorType: 'scim',
			actorId: actor.secretId,
			meta: { from: 'approver', to: 'admin' }
		});

		await remove(groups.admin, who.scimId);

		expect(await roleOf(who.id)).toBe('approver');
		expect(await signedIn(who.token)).toBe(true);
	});

	it('ends the sessions and agents of someone left in no group that gives a role', async () => {
		const who = await person('approver');
		const other = await person('approver');
		const groups = await allGroups({ approver: [who.scimId, other.scimId] });
		await group('Everyone', [who.scimId]);
		await db.update(staffUser).set({ lastLoginAt: new Date() }).where(eq(staffUser.id, who.id));
		const grantId = await connectAgent(who.id);

		await remove(groups.approver, who.scimId);

		expect(await signedIn(who.token)).toBe(false);
		expect(await signedIn(other.token)).toBe(true);
		const [grant] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, grantId));
		expect(grant).toMatchObject({ revokedAt: expect.any(Date), revokedReason: 'no_role' });
		const [row] = await db.select().from(staffUser).where(eq(staffUser.id, who.id));
		expect(row).toMatchObject({ lastLoginAt: null, disabledAt: null });
		expect(await lastEvent(who.id)).toMatchObject({
			action: 'staff.role_removed',
			actorType: 'scim',
			meta: { from: 'approver' }
		});
	});

	it('lets a consent under way connect no agent after the last group is gone', async () => {
		const who = await person('approver');
		const groups = await allGroups({ approver: [who.scimId] });
		await recordStaffLogin(db, who.id);
		await connectAgent(who.id);
		const approve = () =>
			approveAuthorization(
				db,
				{
					client: {
						id: clientIds.at(-1)!,
						clientIdUrl: 'https://agent.example/client.json',
						host: 'agent.example',
						name: null,
						homepage: null,
						registered: false,
						redirectUris: ['https://agent.example/callback']
					},
					redirectUri: 'https://agent.example/callback',
					codeChallenge: randomUUID(),
					state: null,
					resource: 'https://trust.example.com/mcp'
				},
				{ staffId: who.id, role: 'approver' }
			);

		await db.delete(oauthGrant).where(eq(oauthGrant.staffUserId, who.id));
		await remove(groups.approver, who.scimId);

		expect(await approve()).toBeNull();
	});

	it('reaches a staff member who signed in before their SCIM record existed', async () => {
		const id = await staff('contributor');
		const userName = `${randomUUID()}@acme.example`;
		await reconcileLogin(db, id, userName, { claimed: 'contributor', scim: null });
		const { scimId } = await provision(userName);

		const groups = await allGroups({});
		await add(groups.approver, scimId);

		expect(await roleOf(id)).toBe('approver');
	});

	it('follows a renamed record, and not the next one with its old name', async () => {
		const id = await staff('contributor');
		const userName = `${randomUUID()}@acme.example`;
		await reconcileLogin(db, id, userName, { claimed: 'contributor', scim: null });
		const { scimId } = await provision(userName);
		await replaceScimUser(
			db,
			scimId,
			{
				userName: `${randomUUID()}@acme.example`,
				externalId: null,
				displayName: null,
				active: true
			},
			actor
		);
		const successor = await provision(userName);

		const groups = await allGroups({});
		await add(groups.admin, successor.scimId);
		expect(await roleOf(id)).toBe('contributor');

		await add(groups.approver, scimId);
		expect(await roleOf(id)).toBe('approver');
	});

	it('gives nobody back a role that a sign-in lowered, unless it promotes them', async () => {
		const who = await person('admin');
		const other = await person('approver');
		const groups = await allGroups({ admin: [who.scimId], approver: [who.scimId] });
		await reconcileLogin(db, who.id, who.userName, { claimed: 'contributor', scim: SCIM });

		await add(groups.approver, other.scimId);
		expect(await roleOf(who.id)).toBe('contributor');

		await remove(groups.admin, who.scimId);
		expect(await roleOf(who.id)).toBe('contributor');

		await add(groups.admin, who.scimId);
		expect(await roleOf(who.id)).toBe('admin');
	});

	it('writes nothing when the IdP sends the same members again', async () => {
		const who = await person('contributor');
		const groups = await allGroups({ approver: [who.scimId] });
		const before = await lastEvent(who.id);

		await add(groups.approver, who.scimId);

		expect(await lastEvent(who.id)).toEqual(before);
		expect((await getScimGroup(db, groups.approver)).members).toEqual([who.scimId]);
	});

	it('ends access when the group is deleted or renamed away from the setting', async () => {
		const one = await person('approver');
		const two = await person('contributor');
		const groups = await allGroups({ approver: [one.scimId], contributor: [two.scimId] });

		await deleteScimGroup(db, groups.approver, actor, GROUPS);
		await patch(groups.contributor, { op: 'replace', path: 'displayName', value: 'other' });

		expect(await signedIn(one.token)).toBe(false);
		expect(await signedIn(two.token)).toBe(false);
	});
});

describe('while SCIM does not have every group', () => {
	it('lowers and ends nobody as the first groups arrive, and applies them all with the last', async () => {
		const both = await person('admin');
		const outsider = await person('admin');
		await group('contributors', [both.scimId]);
		await group('Approvers', [both.scimId], 'approvers-id');
		const admins = await group('admins');

		expect(await roleOf(both.id)).toBe('admin');
		expect(await signedIn(both.token)).toBe(true);

		await add(admins, (await provision()).scimId);

		expect(await roleOf(both.id)).toBe('approver');
		expect(await roleOf(outsider.id)).toBe('admin');
		expect(await signedIn(outsider.token)).toBe(true);
	});

	it('does not end an admin whose own group has not arrived when they leave another', async () => {
		const who = await person('admin');
		const approvers = await group('Approvers', [who.scimId], 'approvers-id');

		await remove(approvers, who.scimId);

		expect(await signedIn(who.token)).toBe(true);
	});

	it('still ends the last admin, and leaves everyone else as they were', async () => {
		const admin = await person('admin');
		const approver = await person('approver');
		await group('contributors');
		await group('Approvers', [approver.scimId], 'approvers-id');
		const admins = await group('admins', [admin.scimId]);

		await remove(admins, admin.scimId);

		expect(await signedIn(admin.token)).toBe(false);
		expect(await roleOf(approver.id)).toBe('approver');
		expect(await signedIn(approver.token)).toBe(true);
	});
});

describe('a sign-in', () => {
	it.each([
		['approver', 'admin', 'approver'],
		['admin', 'contributor', 'contributor']
	] as const)('with SCIM saying %s and the claim %s gives %s', async (scim, claimed, expected) => {
		const who = await person('contributor');
		await allGroups({ [scim]: [who.scimId] });

		const result = await reconcileLogin(db, who.id, who.userName, { claimed, scim: SCIM });

		expect(result).toEqual({ verdict: 'allowed', role: expected });
		expect(await roleOf(who.id)).toBe(expected);
	});

	it('starts over with older claims, unless a SCIM role caps them', async () => {
		const admin = await person('admin');
		const approver = await person('approver');
		const contributors = await group('contributors');
		await group('Approvers', [admin.scimId], 'approvers-id');
		const admins = await group('admins', [admin.scimId]);
		const early = {
			claimed: 'admin',
			scim: { groups: GROUPS, claimsSince: '-infinity' }
		} as const;
		await add(contributors, approver.scimId);

		expect(await reconcileLogin(db, approver.id, approver.userName, early)).toEqual({
			verdict: 'allowed',
			role: 'contributor'
		});

		// Without an admin SCIM no longer decides, so nothing would cap the claim.
		await remove(admins, admin.scimId);

		expect(await reconcileLogin(db, admin.id, admin.userName, early)).toMatchObject({
			verdict: 'outdated'
		});
		expect(await roleOf(admin.id)).toBe('approver');
	});

	it('takes the claim for someone in no SCIM group, and with SCIM off', async () => {
		const who = await person('contributor');
		const member = await person('contributor');
		await allGroups({ contributor: [member.scimId] });

		await reconcileLogin(db, who.id, who.userName, { claimed: 'admin', scim: SCIM });
		await reconcileLogin(db, member.id, member.userName, { claimed: 'admin', scim: null });

		expect(await roleOf(who.id)).toBe('admin');
		expect(await roleOf(member.id)).toBe('admin');
	});
});

describe('stored groups', () => {
	it('refuses a member that does not exist and changes nothing', async () => {
		const { scimId } = await provision();
		const id = await group('Everyone', [scimId]);

		await expect(add(id, randomUUID())).rejects.toMatchObject({ status: 400 });
		expect((await getScimGroup(db, id)).members).toEqual([scimId]);
	});

	it('keeps the members when a replacement names none', async () => {
		const { scimId } = await provision();
		const id = await group('Everyone', [scimId]);
		const body = { displayName: 'All', externalId: null };

		const kept = await replaceScimGroup(db, id, { ...body, members: null }, actor, GROUPS);
		expect(kept).toMatchObject({ displayName: 'All', members: [scimId] });

		const emptied = await replaceScimGroup(db, id, { ...body, members: new Set() }, actor, GROUPS);
		expect(emptied.members).toEqual([]);
	});

	it('finds one by name or external id', async () => {
		const externalId = randomUUID();
		const id = await group(`Team ${externalId}`, [], externalId);
		const paging = { startIndex: 1, count: 10 };

		for (const filter of [
			{ attribute: 'displayName', value: `team ${externalId}` },
			{ attribute: 'externalId', value: externalId }
		] as const) {
			const { total, rows } = await listScimGroups(db, filter, paging, true);
			expect([total, rows[0]?.id]).toEqual([1, id]);
		}
	});

	it('answers 404 for one that does not exist', async () => {
		await expect(getScimGroup(db, randomUUID())).rejects.toMatchObject({ status: 404 });
		await expect(deleteScimGroup(db, randomUUID(), actor, GROUPS)).rejects.toMatchObject({
			status: 404
		});
	});
});

it('two changes and a sign-in at once all finish', async () => {
	const who = await person('approver');
	const other = await person('approver');
	const groups = await allGroups({ approver: [who.scimId, other.scimId] });

	for (let round = 0; round < 5; round++) {
		await Promise.all([
			add(groups.admin, who.scimId),
			add(groups.contributor, other.scimId),
			reconcileLogin(db, who.id, who.userName, { claimed: 'admin', scim: SCIM }),
			reconcileLogin(db, other.id, other.userName, { claimed: 'admin', scim: SCIM })
		]);
		expect(await roleOf(who.id)).toBe('admin');
		expect(await roleOf(other.id)).toBe('approver');
		await remove(groups.admin, who.scimId);
	}
});
