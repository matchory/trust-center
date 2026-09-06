import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { apiToken } from '../../src/lib/server/db/schema';
import { queryEvents } from '../../src/lib/server/audit';
import { createLabel } from '../../src/lib/server/access/labels';
import {
	createToken,
	resolveToken,
	revokeToken,
	tokenLabelIds,
	touchToken
} from '../../src/lib/server/api/tokens';
import { seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

/**
 * A minted token and the staff id behind it. Every test here needs both and
 * none of them is about the mint arguments, so they live once — a test's first
 * line should be what it is testing.
 */
async function mint(name: string, expiresAt: Date | null = null) {
	const staff = await seedStaff(db);
	const { id, token } = await createToken(db, {
		name,
		capabilities: ['activity:read'],
		expiresAt,
		staffId: staff,
		labelIds: []
	});

	return { staff, id, token };
}

describe('api tokens', () => {
	it('mints a token that resolves, and stores no copy of it', async () => {
		const { id, token } = await mint('crm');

		const resolved = await resolveToken(db, token);
		expect(resolved).toEqual({ id, name: 'crm', capabilities: ['activity:read'] });

		const [row] = await db.select().from(apiToken).where(eq(apiToken.id, id));
		expect(row?.tokenHash).not.toContain(token);
		expect(JSON.stringify(row)).not.toContain(token.split('_')[2]);
	});

	it('records who minted it', async () => {
		const { staff, id } = await mint('audited');

		const [event] = await queryEvents(db, { action: 'api_token.created', subjectId: id });
		expect(event?.actorType).toBe('staff');
		expect(event?.actorId).toBe(staff);
		// The credential never reaches the log, in any column.
		expect(JSON.stringify(event?.meta)).not.toContain('tc_');
	});

	it('refuses a revoked token', async () => {
		const { staff, id, token } = await mint('doomed');

		expect(await resolveToken(db, token)).not.toBeNull();
		await revokeToken(db, { id, staffId: staff });
		expect(await resolveToken(db, token)).toBeNull();

		const [event] = await queryEvents(db, { action: 'api_token.revoked', subjectId: id });
		expect(event?.actorId).toBe(staff);
	});

	it('does not narrate a revocation that did not happen', async () => {
		const { staff, id } = await mint('double-revoke');

		// A double form-submit against an already-revoked token must not write a
		// second event: the log is append-only, so a spurious row is permanent.
		await revokeToken(db, { id, staffId: staff });
		await revokeToken(db, { id, staffId: staff });

		const events = await queryEvents(db, { action: 'api_token.revoked', subjectId: id });
		expect(events).toHaveLength(1);

		// A stale or nonexistent id transitions no row, so it must record nothing.
		const missingId = crypto.randomUUID();
		await revokeToken(db, { id: missingId, staffId: staff });

		const missingEvents = await queryEvents(db, {
			action: 'api_token.revoked',
			subjectId: missingId
		});
		expect(missingEvents).toHaveLength(0);
	});

	it('refuses an expired token', async () => {
		const { token } = await mint('stale', new Date(Date.now() - 1000));

		expect(await resolveToken(db, token)).toBeNull();
	});

	it('refuses a token whose secret is wrong but whose lookup is real', async () => {
		const { token } = await mint('real');

		const [, lookup] = token.split('_');
		const forged = `tc_${lookup}_${'A'.repeat(52)}`;

		expect(await resolveToken(db, forged)).toBeNull();
	});

	it('coarsens last_used_at to five minutes', async () => {
		const { id, token } = await mint('busy');

		await touchToken(db, id);
		const [first] = await db.select().from(apiToken).where(eq(apiToken.id, id));
		expect(first!.lastUsedAt).not.toBeNull();

		await touchToken(db, id);
		const [second] = await db.select().from(apiToken).where(eq(apiToken.id, id));
		expect(second!.lastUsedAt!.getTime()).toBe(first!.lastUsedAt!.getTime());

		// Age the row past the window and the next touch does write.
		await db.execute(sql`
			UPDATE api_token SET last_used_at = now() - interval '6 minutes' WHERE id = ${id}
		`);
		await touchToken(db, id);
		const [third] = await db.select().from(apiToken).where(eq(apiToken.id, id));
		expect(third!.lastUsedAt!.getTime()).toBeGreaterThan(second!.lastUsedAt!.getTime());

		expect(await resolveToken(db, token)).not.toBeNull();
	});
});

describe('token label authority', () => {
	it('stores the labels a token may assert', async () => {
		const labelId = await createLabel(db, {
			key: `auth-${randomUUID().slice(0, 8)}`,
			description: null
		});
		const staff = await seedStaff(db);
		const { id } = await createToken(db, {
			name: 'crm',
			capabilities: ['facts:write'],
			expiresAt: null,
			staffId: staff,
			labelIds: [labelId]
		});

		expect(await tokenLabelIds(db, id)).toEqual([labelId]);
	});

	it('mints a token with no label authority, which can assert nothing', async () => {
		const { id } = await mint('reader');

		expect(await tokenLabelIds(db, id)).toEqual([]);
	});

	// The whole row must fail together: a token that exists with the wrong
	// authority is a credential nobody can reason about, and it is the authority
	// that bounds what a leaked token reaches (spec §12.2).
	it('mints nothing at all when a label id does not exist', async () => {
		const staff = await seedStaff(db);
		const before = await db.select().from(apiToken);

		await expect(
			createToken(db, {
				name: 'broken',
				capabilities: ['facts:write'],
				expiresAt: null,
				staffId: staff,
				labelIds: [randomUUID()]
			})
		).rejects.toThrow();

		expect(await db.select().from(apiToken)).toHaveLength(before.length);
	});
});
