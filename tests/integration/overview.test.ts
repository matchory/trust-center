import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { overviewTiles } from '../../src/lib/server/admin/overview';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, requester } from '../../src/lib/server/db/schema';
import { seedGrant, seedRequester } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;

const grants: string[] = [];
const requesters: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	if (grants.length > 0) await db.delete(accessGrant).where(inArray(accessGrant.id, grants));
	if (requesters.length > 0) {
		await db.delete(requester).where(inArray(requester.id, requesters));
	}

	await close();
});

const days = (n: number) => new Date(Date.now() + n * 24 * 60 * 60 * 1000);

/** A live grant expiring `n` days from now, owned by a requester of its own. */
async function liveGrant(n: number): Promise<string> {
	const requesterId = await seedRequester(db, {
		email: `overview-${randomUUID()}@overview.example`
	});
	requesters.push(requesterId);

	const grantId = await seedGrant(db, { requesterId, expiresAt: days(n) });
	grants.push(grantId);

	return grantId;
}

it('counts a grant that ended inside the window against the ones that started', async () => {
	// §8.1's sub-line is a *net* change, so a window that gained two grants and
	// lost one reads +1. Measured as a delta across this test's own rows: the
	// numbers are deployment-wide and the suite shares one database.
	const before = await overviewTiles(db, { locales: ['en'] });

	await liveGrant(30);
	const revoked = await liveGrant(30);
	await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, revoked));

	const after = await overviewTiles(db, { locales: ['en'] });

	expect(after.activeGrants.count - before.activeGrants.count).toBe(1);
	// Two started, one ended: +1.
	expect(after.activeGrants.net30 - before.activeGrants.net30).toBe(1);
});

it('names the nearest two grants expiring inside the window', async () => {
	// The sub-line is "nearest two by name" (spec §8.1), ordered by expiry
	// rather than by creation — an operator reads it to know who to talk to
	// first.
	await liveGrant(1);
	await liveGrant(5);

	const tiles = await overviewTiles(db, { locales: ['en'] });

	expect(tiles.expiring.count).toBeGreaterThanOrEqual(2);
	expect(tiles.expiring.nearest.length).toBeLessThanOrEqual(2);
	// Ascending by expiry, so the first named is the soonest to lapse.
	const [first, second] = tiles.expiring.nearest;
	expect(first!.expiresAt.getTime()).toBeLessThanOrEqual(second!.expiresAt.getTime());
});

it('leaves an expired grant out of the live count', async () => {
	// A lapsed grant confers nothing — `grantedDocuments` filters on
	// `expires_at`, so there is no window in which one still works, and the
	// tile must not suggest otherwise.
	const before = await overviewTiles(db, { locales: ['en'] });

	await liveGrant(-1);

	const after = await overviewTiles(db, { locales: ['en'] });
	expect(after.activeGrants.count).toBe(before.activeGrants.count);
});
