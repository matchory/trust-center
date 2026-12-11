import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/lib/server/db';
import {
	consumeRateLimit,
	consumeRateLimitIfItFits,
	rateLimitKey
} from '../../src/lib/server/ratelimit';
import type { Db } from '../../src/lib/server/db';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
});

afterAll(async () => {
	await close();
});

describe('consumeRateLimit', () => {
	it('allows up to the limit and refuses past it', async () => {
		const key = randomUUID();

		for (let i = 0; i < 3; i++) {
			expect((await consumeRateLimit(db, { key, limit: 3, windowSeconds: 60 })).allowed).toBe(true);
		}

		const refused = await consumeRateLimit(db, { key, limit: 3, windowSeconds: 60 });
		expect(refused.allowed).toBe(false);
		expect(refused.retryAfterSeconds).toBeGreaterThan(0);
		expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
	});

	it('counts a cost as that many attempts', async () => {
		// A limit on how much one caller sends, rather than on how often it asks.
		const key = randomUUID();
		const spend = (cost: number) =>
			consumeRateLimit(db, { key, limit: 100, windowSeconds: 60, cost });

		expect((await spend(60)).allowed).toBe(true);
		expect((await spend(40)).allowed).toBe(true);
		expect((await spend(1)).allowed).toBe(false);
	});

	it('keeps separate keys separate', async () => {
		const a = randomUUID();
		const b = randomUUID();

		await consumeRateLimit(db, { key: a, limit: 1, windowSeconds: 60 });

		expect((await consumeRateLimit(db, { key: a, limit: 1, windowSeconds: 60 })).allowed).toBe(
			false
		);
		expect((await consumeRateLimit(db, { key: b, limit: 1, windowSeconds: 60 })).allowed).toBe(
			true
		);
	});

	it('starts a fresh window once the old one has passed', async () => {
		const key = randomUUID();

		expect((await consumeRateLimit(db, { key, limit: 1, windowSeconds: 1 })).allowed).toBe(true);
		expect((await consumeRateLimit(db, { key, limit: 1, windowSeconds: 1 })).allowed).toBe(false);

		await new Promise((resolve) => setTimeout(resolve, 1100));

		expect((await consumeRateLimit(db, { key, limit: 1, windowSeconds: 1 })).allowed).toBe(true);
	});

	it('counts concurrent attempts exactly once each', async () => {
		// A read-then-write limiter lets several callers all observe "under the
		// limit" and all proceed. One upsert cannot.
		const key = randomUUID();

		const results = await Promise.all(
			Array.from({ length: 10 }, () => consumeRateLimit(db, { key, limit: 4, windowSeconds: 60 }))
		);

		expect(results.filter((r) => r.allowed)).toHaveLength(4);
	});

	it('does not store the identifier it limits on', async () => {
		const key = rateLimitKey('request', 'someone@acme.example');

		expect(key).not.toContain('someone');
		expect(key).not.toContain('acme.example');
		expect(key.startsWith('request:')).toBe(true);
	});

	it('keys the same identifier consistently regardless of case or padding', async () => {
		expect(rateLimitKey('request', 'Someone@Acme.example ')).toBe(
			rateLimitKey('request', 'someone@acme.example')
		);
	});
});

describe('consumeRateLimitIfItFits', () => {
	const spend = (key: string, cost: number, windowSeconds = 60) =>
		consumeRateLimitIfItFits(db, { key, limit: 100, windowSeconds, cost });

	it('spends a cost that fits and says what remains', async () => {
		const key = randomUUID();

		expect(await spend(key, 60)).toMatchObject({ allowed: true, remaining: 40 });
		expect(await spend(key, 40)).toMatchObject({ allowed: true, remaining: 0 });
	});

	it('refuses a cost that does not fit without spending any of it', async () => {
		const key = randomUUID();
		await spend(key, 60);

		const refused = await spend(key, 50);
		expect(refused).toMatchObject({ allowed: false, remaining: 40 });
		expect(refused.retryAfterSeconds).toBeGreaterThan(0);
		expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);

		// What was refused was not counted: all of what remains still fits.
		expect(await spend(key, 40)).toMatchObject({ allowed: true, remaining: 0 });
	});

	it('refuses a first cost larger than the limit, and stores nothing for it', async () => {
		const key = randomUUID();

		expect(await spend(key, 101)).toMatchObject({ allowed: false, remaining: 100 });
		expect(await spend(key, 100)).toMatchObject({ allowed: true, remaining: 0 });
	});

	it('starts a fresh window once the old one has passed', async () => {
		const key = randomUUID();
		await spend(key, 100, 1);
		expect((await spend(key, 1, 1)).allowed).toBe(false);

		await new Promise((resolve) => setTimeout(resolve, 1100));

		expect(await spend(key, 100, 1)).toMatchObject({ allowed: true, remaining: 0 });
	});

	it('admits concurrent spends only as far as they fit', async () => {
		const key = randomUUID();

		const results = await Promise.all(Array.from({ length: 10 }, () => spend(key, 30)));

		expect(results.filter((result) => result.allowed)).toHaveLength(3);
		expect(await spend(key, 10)).toMatchObject({ allowed: true, remaining: 0 });
	});
});
