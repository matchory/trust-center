import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createScimSecret } from '../../src/lib/server/scim/secret';
import { upsertStaffUser } from '../../src/lib/server/auth/session';
import { createDb, type Db } from '../../src/lib/server/db';
import { scimSecret, scimUser, staffUser } from '../../src/lib/server/db/schema';
import {
	createScimUser,
	patchScimUser,
	reconcileLogin,
	type ScimActor
} from '../../src/lib/server/scim/users';

/** A SCIM update locks its record, then the staff row; a sign-in must keep that order. */

let db: Db;
let close: () => Promise<void>;
let holder: Db;
let closeHolder: () => Promise<void>;
let actor: ScimActor;

const staffIds: string[] = [];
const scimIds: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	({ db: holder, close: closeHolder } = createDb(url));

	const created = await createScimSecret(db, { staffId: await staff() });
	if (created === 'limit') throw new Error('another file left two live SCIM secrets');
	actor = { secretId: created.id };
});

/** The secret before the staff row it names as `created_by`. */
afterAll(async () => {
	await db.delete(scimUser).where(inArray(scimUser.id, scimIds));
	await db.delete(scimSecret).where(eq(scimSecret.id, actor.secretId));
	await db.delete(staffUser).where(inArray(staffUser.id, staffIds));
	await closeHolder();
	await close();
});

async function staff(): Promise<string> {
	const sub = `scim-lock-${randomUUID()}`;
	const user = await upsertStaffUser(db, {
		oidcSub: sub,
		email: `${sub}@acme.example`,
		name: 'Staff',
		role: 'admin'
	});
	staffIds.push(user.id);
	return user.id;
}

async function provision(userName: string): Promise<string> {
	const row = await createScimUser(
		db,
		{ userName, externalId: null, displayName: null, active: true },
		actor
	);
	scimIds.push(row.id);
	return row.id;
}

const signIn = async (staffId: string, name: string) =>
	(await reconcileLogin(db, staffId, name, { claimed: 'admin', scim: null })).verdict;

const uniqueName = () => `${randomUUID()}@acme.example`;

const waitingOnRecords = () => waitingOn('scim_user');
const waitingOnStaff = () => waitingOn('staff_user');

async function waitingOn(table: string): Promise<number> {
	const rows = await db.execute<{ n: string }>(sql`
		SELECT count(*)::text AS n FROM pg_stat_activity
		WHERE wait_event_type = 'Lock' AND datname = current_database()
		  AND query ILIKE ${`%"${table}"%`}`);
	return Number(rows[0]?.n ?? 0);
}

async function raceWithScimUpdate(recordId: string, staffId: string, login: () => Promise<string>) {
	let recordLocked!: () => void;
	const isRecordLocked = new Promise<void>((resolve) => (recordLocked = resolve));
	let proceed!: () => void;
	const mayLockStaff = new Promise<void>((resolve) => (proceed = resolve));

	const scim = holder.transaction(async (tx) => {
		await tx.execute(sql`SELECT id FROM scim_user WHERE id = ${recordId} FOR UPDATE`);
		recordLocked();
		await mayLockStaff;
		await tx.execute(sql`SELECT id FROM staff_user WHERE id = ${staffId} FOR UPDATE`);
	});
	await isRecordLocked;

	const attempt = login();

	const deadline = Date.now() + 10_000;
	while ((await waitingOnRecords()) < 1) {
		if (Date.now() > deadline) throw new Error('the sign-in never waited on the record');
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	proceed();

	return Promise.allSettled([scim, attempt]);
}

it('a sign-in waits for a SCIM update of its record instead of deadlocking with it', async () => {
	const name = uniqueName();
	const recordId = await provision(name);
	const staffId = await staff();

	const [scim, login] = await raceWithScimUpdate(recordId, staffId, () => signIn(staffId, name));

	expect(scim.status).toBe('fulfilled');
	expect(login).toEqual({ status: 'fulfilled', value: 'allowed' });
});

it('a sign-in that lets go of an old record waits for a SCIM update of that record', async () => {
	const oldName = uniqueName();
	const oldRecordId = await provision(oldName);
	const staffId = await staff();
	await signIn(staffId, oldName);

	const newName = uniqueName();
	const newRecordId = await provision(newName);

	const [scim, login] = await raceWithScimUpdate(oldRecordId, staffId, () =>
		signIn(staffId, newName)
	);

	expect(scim.status).toBe('fulfilled');
	expect(login).toEqual({ status: 'fulfilled', value: 'allowed' });

	const links = await db
		.select({ id: scimUser.id, staffUserId: scimUser.staffUserId })
		.from(scimUser)
		.where(inArray(scimUser.id, [oldRecordId, newRecordId]));
	expect(new Map(links.map((row) => [row.id, row.staffUserId]))).toEqual(
		new Map([
			[oldRecordId, null],
			[newRecordId, staffId]
		])
	);
});

it('a deactivation spares somebody who is signing in under another record', async () => {
	const oldName = uniqueName();
	const staffId = await staff();
	await signIn(staffId, oldName);
	const oldRecordId = await provision(oldName);
	const newName = uniqueName();
	await provision(newName);

	let signedIn!: () => void;
	const hasSignedIn = new Promise<void>((resolve) => (signedIn = resolve));
	let commit!: () => void;
	const mayCommit = new Promise<void>((resolve) => (commit = resolve));
	const login = holder.transaction(async (tx) => {
		await reconcileLogin(tx as unknown as Db, staffId, newName, { claimed: 'admin', scim: null });
		signedIn();
		await mayCommit;
	});
	await hasSignedIn;

	const deactivation = patchScimUser(
		db,
		oldRecordId,
		{ Operations: [{ op: 'replace', path: 'active', value: false }] },
		actor
	);
	const deadline = Date.now() + 10_000;
	while ((await waitingOnStaff()) < 1) {
		if (Date.now() > deadline) throw new Error('the deactivation never waited on the staff row');
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	commit();
	await Promise.all([login, deactivation]);

	const [row] = await db.select().from(staffUser).where(eq(staffUser.id, staffId));
	expect(row!.disabledAt).toBeNull();
});
