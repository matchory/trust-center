import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStaffSession, validateStaffSession } from '../../src/lib/server/auth/session';
import { endColleagueAccess, listSignedIn } from '../../src/lib/server/auth/signed-in';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	oauthClient,
	oauthGrant,
	staffSession,
	staffUser
} from '../../src/lib/server/db/schema';
import { connectionBlocked } from '../../src/lib/server/oauth/grants';
import { seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;
let admin: string;
let clientId: string;
const people: string[] = [];
const origin = { ip: '203.0.113.30', ua: 'Admin Browser' };

beforeAll(async () => {
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	admin = await person();
	const url = `https://signed-in-${randomUUID()}.example/client.json`;
	const [client] = await db
		.insert(oauthClient)
		.values({
			clientIdUrl: url,
			host: new URL(url).host,
			metadata: { client_id: url, redirect_uris: ['http://127.0.0.1/callback'] },
			fetchedAt: new Date(),
			cacheUntil: new Date(Date.now() + 3_600_000)
		})
		.returning({ id: oauthClient.id });
	clientId = client!.id;
});

afterAll(async () => {
	await db.delete(oauthGrant).where(eq(oauthGrant.clientId, clientId));
	await db.delete(oauthClient).where(eq(oauthClient.id, clientId));
	await db.delete(staffSession).where(inArray(staffSession.staffUserId, people));
	await db.delete(staffUser).where(inArray(staffUser.id, people));
	await close();
});

async function person(): Promise<string> {
	const id = await seedStaff(db);
	people.push(id);
	return id;
}

const signIn = (staffUserId: string, ttlHours = 1) =>
	createStaffSession(db, { staffUserId, ttlHours });

const connect = (staffUserId: string) =>
	db.insert(oauthGrant).values({
		staffUserId,
		clientId,
		clientHost: 'agent.example',
		resource: 'https://trust.example.test/mcp',
		consentedRole: 'approver'
	});

const recorded = (staffId: string) =>
	db
		.select()
		.from(auditEvent)
		.where(and(eq(auditEvent.action, 'staff.access_ended'), eq(auditEvent.subjectId, staffId)));

describe('listSignedIn', () => {
	it('names who has a session or an agent, and nobody else', async () => {
		const [both, agentOnly, expired, none] = [
			await person(),
			await person(),
			await person(),
			await person()
		];
		await signIn(both);
		await connect(both);
		await connect(agentOnly);
		await signIn(expired, -1);

		const listed = (await listSignedIn(db)).filter(({ id }) =>
			[both, agentOnly, expired, none].includes(id)
		);

		expect(
			listed
				.map(({ id, hasSession, agents }) => ({ id, hasSession, agents }))
				.sort((a, b) => Number(b.hasSession) - Number(a.hasSession))
		).toEqual([
			{ id: both, hasSession: true, agents: 1 },
			{ id: agentOnly, hasSession: false, agents: 1 }
		]);
	});
});

describe('endColleagueAccess', () => {
	it('ends every session and agent of that person, and of nobody else', async () => {
		const [leaving, staying] = [await person(), await person()];
		await db.update(staffUser).set({ lastLoginAt: new Date() }).where(eq(staffUser.id, leaving));
		const sessions = [await signIn(leaving), await signIn(leaving)];
		const other = await signIn(staying);
		await connect(leaving);

		expect(await endColleagueAccess(db, { staffId: leaving, byStaffId: admin, origin })).toBe(true);

		for (const { token } of sessions) expect(await validateStaffSession(db, token)).toBeNull();
		expect(await validateStaffSession(db, other.token)).not.toBeNull();
		expect(await listSignedIn(db, leaving)).toEqual([]);
		expect(await connectionBlocked(db, { staffId: leaving, clientId })).toBe(true);
		const [row] = await db.select().from(staffUser).where(eq(staffUser.id, leaving));
		expect(row).toMatchObject({ lastLoginAt: null, disabledAt: null });
		expect(await recorded(leaving)).toMatchObject([
			{ actorType: 'staff', actorId: admin, ip: origin.ip, ua: origin.ua, meta: null }
		]);
	});

	it('records one event for two presses', async () => {
		const leaving = await person();
		await signIn(leaving);
		const end = () => endColleagueAccess(db, { staffId: leaving, byStaffId: admin, origin });

		expect((await Promise.all([end(), end()])).sort()).toEqual([false, true]);
		expect(await recorded(leaving)).toHaveLength(1);
	});

	it('lets two admins end each other’s access at once', async () => {
		const [a, b] = [await person(), await person()];
		for (const id of [a, b]) {
			await signIn(id);
			await connect(id);
		}

		expect(
			await Promise.all([
				endColleagueAccess(db, { staffId: a, byStaffId: b, origin }),
				endColleagueAccess(db, { staffId: b, byStaffId: a, origin })
			])
		).toEqual([true, true]);
	});
});
