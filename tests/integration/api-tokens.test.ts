import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { apiToken } from '../../src/lib/server/db/schema';
import { queryEvents } from '../../src/lib/server/audit';
import {
	createToken,
	resolveToken,
	revokeToken,
	touchToken
} from '../../src/lib/server/api/tokens';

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

async function staffId(): Promise<string> {
	const rows = (await db.execute(sql`
		INSERT INTO staff_user (oidc_sub, email, name, role)
		VALUES (
			${`sub-${crypto.randomUUID()}`},
			${`${crypto.randomUUID()}@example.test`},
			'Test Staff',
			'admin'
		)
		RETURNING id
	`)) as unknown as { id: string }[];
	return rows[0]!.id;
}

describe('api tokens', () => {
	it('mints a token that resolves, and stores no copy of it', async () => {
		const staff = await staffId();
		const { id, token } = await createToken(db, {
			name: 'crm',
			capabilities: ['activity:read'],
			expiresAt: null,
			staffId: staff
		});

		const resolved = await resolveToken(db, token);
		expect(resolved).toEqual({ id, name: 'crm', capabilities: ['activity:read'] });

		const [row] = await db.select().from(apiToken).where(eq(apiToken.id, id));
		expect(row?.tokenHash).not.toContain(token);
		expect(JSON.stringify(row)).not.toContain(token.split('_')[2]);
	});

	it('records who minted it', async () => {
		const staff = await staffId();
		const { id } = await createToken(db, {
			name: 'audited',
			capabilities: ['activity:read'],
			expiresAt: null,
			staffId: staff
		});

		const [event] = await queryEvents(db, { action: 'api_token.created', subjectId: id });
		expect(event?.actorType).toBe('staff');
		expect(event?.actorId).toBe(staff);
		// The credential never reaches the log, in any column.
		expect(JSON.stringify(event?.meta)).not.toContain('tc_');
	});

	it('refuses a revoked token', async () => {
		const staff = await staffId();
		const { id, token } = await createToken(db, {
			name: 'doomed',
			capabilities: ['activity:read'],
			expiresAt: null,
			staffId: staff
		});

		expect(await resolveToken(db, token)).not.toBeNull();
		await revokeToken(db, { id, staffId: staff });
		expect(await resolveToken(db, token)).toBeNull();

		const [event] = await queryEvents(db, { action: 'api_token.revoked', subjectId: id });
		expect(event?.actorId).toBe(staff);
	});

	it('does not narrate a revocation that did not happen', async () => {
		const staff = await staffId();
		const { id } = await createToken(db, {
			name: 'double-revoke',
			capabilities: ['activity:read'],
			expiresAt: null,
			staffId: staff
		});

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
		const staff = await staffId();
		const { token } = await createToken(db, {
			name: 'stale',
			capabilities: ['activity:read'],
			expiresAt: new Date(Date.now() - 1000),
			staffId: staff
		});

		expect(await resolveToken(db, token)).toBeNull();
	});

	it('refuses a token whose secret is wrong but whose lookup is real', async () => {
		const staff = await staffId();
		const { token } = await createToken(db, {
			name: 'real',
			capabilities: ['activity:read'],
			expiresAt: null,
			staffId: staff
		});

		const [, lookup] = token.split('_');
		const forged = `tc_${lookup}_${'A'.repeat(52)}`;

		expect(await resolveToken(db, forged)).toBeNull();
	});

	it('coarsens last_used_at to five minutes', async () => {
		const staff = await staffId();
		const { id, token } = await createToken(db, {
			name: 'busy',
			capabilities: ['activity:read'],
			expiresAt: null,
			staffId: staff
		});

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
