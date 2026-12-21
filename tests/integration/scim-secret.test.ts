import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { upsertStaffUser } from '../../src/lib/server/auth/session';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent, scimSecret, staffUser } from '../../src/lib/server/db/schema';
import {
	createScimSecret,
	listScimSecrets,
	resolveScimSecret,
	revokeScimSecret
} from '../../src/lib/server/scim/secret';

let db: Db;
let close: () => Promise<void>;
let staffId: string;

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));

	const sub = `scim-secret-${randomUUID()}`;
	const user = await upsertStaffUser(db, {
		oidcSub: sub,
		email: `${sub}@acme.example`,
		name: 'Staff',
		role: 'admin'
	});
	staffId = user.id;
});

const removeOwn = () => db.delete(scimSecret).where(eq(scimSecret.createdByStaffId, staffId));

beforeEach(removeOwn);

afterAll(async () => {
	await removeOwn();
	await db.delete(staffUser).where(inArray(staffUser.id, [staffId]));
	await close();
});

async function create() {
	const created = await createScimSecret(db, { staffId });
	if (created === 'limit') throw new Error('unexpected limit');
	return created;
}

const events = (subjectId: string, action: string) =>
	db
		.select()
		.from(auditEvent)
		.where(and(eq(auditEvent.subjectId, subjectId), eq(auditEvent.action, action)));

describe('the SCIM secret', () => {
	it('resolves until it is revoked, and is recorded without its value', async () => {
		const { id, secret } = await create();
		expect(await resolveScimSecret(db, secret)).toEqual({ id });
		expect(await resolveScimSecret(db, `${secret}x`)).toBeNull();

		const [stored] = await db.select().from(scimSecret).where(eq(scimSecret.id, id));
		expect(JSON.stringify(stored)).not.toContain(secret);
		expect(stored?.lastUsedAt).not.toBeNull();
		expect(JSON.stringify(await listScimSecrets(db))).not.toContain(stored!.secretHash);

		const [created] = await events(id, 'scim_secret.created');
		expect(created).toMatchObject({ actorType: 'staff', actorId: staffId });
		expect(JSON.stringify(created?.meta ?? {})).not.toContain(secret);

		expect(await revokeScimSecret(db, { id, staffId })).toBe(true);
		expect(await resolveScimSecret(db, secret)).toBeNull();
	});

	it('records one revocation for a double submit, and none for an unknown id', async () => {
		const { id } = await create();
		expect(await revokeScimSecret(db, { id, staffId })).toBe(true);
		expect(await revokeScimSecret(db, { id, staffId })).toBe(true);
		expect(await events(id, 'scim_secret.revoked')).toHaveLength(1);

		const unknown = randomUUID();
		expect(await revokeScimSecret(db, { id: unknown, staffId })).toBe(false);
		expect(await events(unknown, 'scim_secret.revoked')).toHaveLength(0);
	});

	it('keeps two live at most, counted under concurrency, and frees a place on revocation', async () => {
		const results = await Promise.all(
			Array.from({ length: 5 }, () => createScimSecret(db, { staffId }))
		);
		const made = results.filter((result) => result !== 'limit');
		expect(made).toHaveLength(2);

		await revokeScimSecret(db, { id: made[0]!.id, staffId });
		expect(await createScimSecret(db, { staffId })).not.toBe('limit');
	});
});
