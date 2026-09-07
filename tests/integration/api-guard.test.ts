import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

/**
 * `requireToken` reaches for `getDb()`, a lazy singleton that reads
 * `process.env` on first call — so the environment has to be complete before
 * the first call rather than before the import, and every module that reaches
 * one is imported dynamically below. `delivery-serve.test.ts` established this
 * shape; vitest runs integration files in isolated forks, so owning
 * `process.env` here affects no other file.
 */
beforeAll(() => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
});

// Every token this file mints, and the limiter bucket each one owns. The suite
// shares one database and other files (`nda-delivery.test.ts`) delete
// `api_token` unscoped, so a row left here becomes a foreign-key failure in a
// file that has nothing to do with this one — the pattern `facts.test.ts`
// documents. The rate_limit rows go too: they are keyed by token id, so a
// leftover is dead weight rather than a hazard, but the retention sweep is the
// only other thing that would ever remove them.
const createdTokenIds: string[] = [];

afterAll(async () => {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
	const { apiToken, rateLimit } = await import('../../src/lib/server/db/schema');

	if (createdTokenIds.length === 0) return;

	const db = getDb();
	await db.delete(rateLimit).where(
		inArray(
			rateLimit.key,
			createdTokenIds.map((id) => rateLimitKey('api', id))
		)
	);
	await db.delete(apiToken).where(inArray(apiToken.id, createdTokenIds));
});

/** A `facts:write`-only token, so `activity:read` is the capability it lacks. */
async function seedToken(): Promise<{ id: string; credential: string }> {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { createToken } = await import('../../src/lib/server/api/tokens');

	const db = getDb();
	const created = await createToken(db, {
		name: `guard-${randomUUID().slice(0, 8)}`,
		capabilities: ['facts:write'],
		labelIds: [],
		expiresAt: null,
		staffId: await seedStaff(db)
	});

	createdTokenIds.push(created.id);
	return { id: created.id, credential: created.token };
}

function eventFor(credential: string) {
	return fakeRequestEvent({
		params: {},
		headers: { authorization: `Bearer ${credential}` }
	});
}

// Spec §3.6 as amended: the slot is consumed immediately after `resolveToken`,
// so the budget counts authenticated calls and not accepted ones. Shipped the
// other way round, a token calling a route outside its capabilities was
// throttled by nothing at all.
describe('rate limiting precedes the capability check', () => {
	it('charges a call the capability check goes on to refuse', async () => {
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { requireToken } = await import('../../src/lib/server/api/guard');
		const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
		const { rateLimit } = await import('../../src/lib/server/db/schema');

		const token = await seedToken();

		await expect(requireToken(eventFor(token.credential), 'activity:read')).rejects.toMatchObject({
			status: 403
		});

		const [row] = await getDb()
			.select({ count: rateLimit.count })
			.from(rateLimit)
			.where(eq(rateLimit.key, rateLimitKey('api', token.id)));

		expect(row?.count).toBe(1);
	});

	it('answers 429 rather than 403 once an exhausted token asks for what it may not have', async () => {
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { requireToken } = await import('../../src/lib/server/api/guard');
		const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
		const { rateLimit } = await import('../../src/lib/server/db/schema');

		const token = await seedToken();

		// The window seeded at the budget rather than driven there by 120 real
		// calls: the limit is `consumeRateLimit`'s own contract, already covered
		// in `ratelimit.test.ts`, and what this file is about is the order.
		await getDb()
			.insert(rateLimit)
			.values({ key: rateLimitKey('api', token.id), windowStart: sql`now()`, count: 120 });

		await expect(requireToken(eventFor(token.credential), 'activity:read')).rejects.toMatchObject({
			status: 429
		});
	});

	it('still refuses an unusable credential before charging anybody', async () => {
		const { requireToken } = await import('../../src/lib/server/api/guard');

		// No identity to charge: the bucket is keyed by token, so a credential
		// that resolves to nothing cannot consume a slot (backlog RATE-PREAUTH).
		await expect(requireToken(eventFor('not-a-token'), 'facts:write')).rejects.toMatchObject({
			status: 401
		});
	});
});
