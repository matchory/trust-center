import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { recordStaffLogin } from '../../src/lib/server/auth/session';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	oauthClient,
	oauthGrant,
	scimGroup,
	scimGroupMember,
	scimUser,
	staffUser
} from '../../src/lib/server/db/schema';
import { revokeGrant } from '../../src/lib/server/oauth/grants';
import { deleteScimGroup, patchScimGroup } from '../../src/lib/server/scim/groups';
import { seedStaff } from '../setup/fixtures';

const GROUPS = { admin: `admins-${randomUUID()}` };
const actor = { secretId: randomUUID() };

let db: Db;
let close: () => Promise<void>;
let holder: Db;
let closeHolder: () => Promise<void>;
let clientId: string;

const staffIds: string[] = [];
const scimIds: string[] = [];
const groupIds: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL!;
	({ db, close } = createDb(url));
	({ db: holder, close: closeHolder } = createDb(url));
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
	clientId = client!.id;
});

afterAll(async () => {
	await db.delete(scimGroup).where(inArray(scimGroup.id, groupIds));
	await db.delete(scimUser).where(inArray(scimUser.id, scimIds));
	await db.delete(oauthGrant).where(eq(oauthGrant.clientId, clientId));
	await db.delete(oauthClient).where(eq(oauthClient.id, clientId));
	await db.delete(staffUser).where(inArray(staffUser.id, staffIds));
	await closeHolder();
	await close();
});

/** In SCIM id order, the order a group change takes them in. */
async function adminsInOneGroup(count: number) {
	const people = [];
	for (const scimId of Array.from({ length: count }, () => randomUUID()).sort()) {
		const staffId = await seedStaff(db);
		staffIds.push(staffId);
		await recordStaffLogin(db, staffId);
		await db
			.insert(scimUser)
			.values({ id: scimId, userName: `${scimId}@acme.example`, staffUserId: staffId });
		scimIds.push(scimId);
		people.push({ scimId, staffId });
	}
	const [group] = await db.insert(scimGroup).values({ displayName: GROUPS.admin }).returning();
	groupIds.push(group!.id);
	await db
		.insert(scimGroupMember)
		.values(people.map(({ scimId }) => ({ groupId: group!.id, scimUserId: scimId })));
	return { groupId: group!.id, people };
}

async function grant(staffId: string, id: string = randomUUID()): Promise<string> {
	await db.insert(oauthGrant).values({
		id,
		staffUserId: staffId,
		clientId,
		clientHost: 'agent.example',
		resource: 'https://trust.example.com/mcp',
		consentedRole: 'admin'
	});
	return id;
}

async function untilBlocked(): Promise<void> {
	const deadline = Date.now() + 10_000;
	for (;;) {
		const [row] = await db.execute<{ waiting: number }>(
			sql`SELECT count(*)::int AS waiting FROM pg_stat_activity
				WHERE wait_event_type = 'Lock' AND datname = current_database()`
		);
		if (row!.waiting > 0) return;
		if (Date.now() > deadline) throw new Error('the group change never waited for a lock');
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/** Runs the group's deletion between two steps of another transaction. */
async function deleteBetween(
	groupId: string,
	first: (tx: Db) => Promise<unknown>,
	second: (tx: Db) => Promise<unknown>
) {
	let deletion: Promise<void> | undefined;
	const other = holder.transaction(async (raw) => {
		const tx = raw as unknown as Db;
		await first(tx);
		deletion = deleteScimGroup(db, groupId, actor, GROUPS);
		deletion.catch(() => {});
		await untilBlocked();
		await second(tx);
	});
	const outcomes = await Promise.allSettled([other]);
	return [...outcomes, ...(await Promise.allSettled([deletion]))].map((outcome) =>
		outcome.status === 'fulfilled' ? 'done' : (outcome.reason.cause?.code ?? outcome.reason)
	);
}

it('an admin who ends a colleague’s connection as both leave the group does not deadlock', async () => {
	const { groupId, people } = await adminsInOneGroup(2);
	const [colleague, admin] = people as [(typeof people)[0], (typeof people)[0]];
	const grantId = await grant(colleague.staffId);

	const outcomes = await deleteBetween(
		groupId,
		(tx) => tx.select().from(staffUser).where(eq(staffUser.id, admin.staffId)).for('key share'),
		(tx) => revokeGrant(tx, { grantId, byStaffId: admin.staffId })
	);

	expect(outcomes).toEqual(['done', 'done']);
});

it('ending every connection of a client as its people leave the group does not deadlock', async () => {
	const { groupId, people } = await adminsInOneGroup(2);
	const outsider = await seedStaff(db);
	staffIds.push(outsider);
	const [low, high] = [randomUUID(), randomUUID()].sort() as [string, string];
	await grant(people[0]!.staffId, high);
	await grant(people[1]!.staffId, low);
	const end = (grantId: string) => (tx: Db) => revokeGrant(tx, { grantId, byStaffId: outsider });

	expect(await deleteBetween(groupId, end(low), end(high))).toEqual(['done', 'done']);
});

it('a change waits for nobody whose membership it leaves alone', async () => {
	const { groupId, people } = await adminsInOneGroup(2);
	const [leaver, stayer] = people as [(typeof people)[0], (typeof people)[0]];

	await holder.transaction(async (tx) => {
		await tx.select().from(scimUser).where(eq(scimUser.id, stayer.scimId)).for('update');
		await db.transaction(async (raw) => {
			await raw.execute(sql`SET LOCAL lock_timeout = '2s'`);
			await patchScimGroup(
				raw as unknown as Db,
				groupId,
				{ Operations: [{ op: 'remove', path: `members[value eq "${leaver.scimId}"]` }] },
				actor,
				GROUPS
			);
		});
	});

	const [row] = await db.select().from(staffUser).where(eq(staffUser.id, leaver.staffId));
	expect(row!.lastLoginAt).toBeNull();
});
