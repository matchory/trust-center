import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createScimSecret } from '../../src/lib/server/scim/secret';
import { upsertStaffUser } from '../../src/lib/server/auth/session';
import { createDb, type Db } from '../../src/lib/server/db';
import { scimSecret, scimUser, staffUser } from '../../src/lib/server/db/schema';
import { createScimUser, reconcileLogin, type ScimActor } from '../../src/lib/server/scim/users';

/**
 * A sign-in and a SCIM update for the same person take their locks in one
 * order: the SCIM records first, then the staff row. A SCIM update locks its
 * record and then, in `enforce`, the person; a sign-in that locked the person
 * first and a record second could deadlock with it (LOGIN-SCIM-LOCK-ORDER).
 *
 * A second connection plays the SCIM update, pausing between its two locks
 * until the sign-in is waiting, which is the interleaving that deadlocks.
 */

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

const uniqueName = () => `${randomUUID()}@acme.example`;

/** Backends waiting on a lock in a statement on `scim_user`. */
async function waitingOnRecords(): Promise<number> {
	const rows = await db.execute<{ n: string }>(sql`
		SELECT count(*)::text AS n FROM pg_stat_activity
		WHERE wait_event_type = 'Lock'
		  AND query ILIKE '%"scim_user"%'`);
	return Number(rows[0]?.n ?? 0);
}

/**
 * Runs `login` while the holder plays a SCIM update of `recordId`: the record
 * locked, then, once the sign-in waits, the staff row. Deadlocked, Postgres
 * aborts one of the two, and the settled results say which.
 */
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

	const signIn = login();

	const deadline = Date.now() + 10_000;
	while ((await waitingOnRecords()) < 1) {
		if (Date.now() > deadline) throw new Error('the sign-in never waited on the record');
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	proceed();

	return Promise.allSettled([scim, signIn]);
}

it('a sign-in waits for a SCIM update of its record instead of deadlocking with it', async () => {
	const name = uniqueName();
	const recordId = await provision(name);
	const staffId = await staff();

	const [scim, signIn] = await raceWithScimUpdate(recordId, staffId, () =>
		reconcileLogin(db, staffId, name)
	);

	expect(scim.status).toBe('fulfilled');
	expect(signIn).toEqual({ status: 'fulfilled', value: 'allowed' });
});

it('a sign-in that lets go of an old record waits for a SCIM update of that record', async () => {
	const oldName = uniqueName();
	const oldRecordId = await provision(oldName);
	const staffId = await staff();
	await reconcileLogin(db, staffId, oldName);

	const newName = uniqueName();
	const newRecordId = await provision(newName);

	const [scim, signIn] = await raceWithScimUpdate(oldRecordId, staffId, () =>
		reconcileLogin(db, staffId, newName)
	);

	expect(scim.status).toBe('fulfilled');
	expect(signIn).toEqual({ status: 'fulfilled', value: 'allowed' });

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
