import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { staffUser } from '../../src/lib/server/db/schema';
import { upsertStaffUser } from '../../src/lib/server/auth/session';
import { rejectionCause } from '../helpers/db';

let db: Db;
let close: () => Promise<void>;
const oidcSub = `staff-role-${crypto.randomUUID()}`;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await db.delete(staffUser).where(eq(staffUser.oidcSub, oidcSub));
	await close();
});

describe('staff_user role', () => {
	it('stores the contributor role', async () => {
		const row = await upsertStaffUser(db, {
			oidcSub,
			email: `${oidcSub}@example.test`,
			name: 'Contributor',
			role: 'contributor'
		});

		expect(row.role).toBe('contributor');
	});

	it('still refuses a role outside the known set', async () => {
		const cause = await rejectionCause(
			db.insert(staffUser).values({
				oidcSub: `${oidcSub}-v`,
				email: `${oidcSub}-v@example.test`,
				name: 'V',
				role: 'viewer' as never
			})
		);

		expect(cause).toMatch(/staff_user_role_check/);
	});
});
