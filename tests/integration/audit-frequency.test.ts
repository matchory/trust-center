import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordEvent } from '../../src/lib/server/audit';
import { eventFrequency } from '../../src/lib/server/audit/frequency';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent } from '../../src/lib/server/db/schema';

const total = (counted: { buckets: { count: number }[] }) =>
	counted.buckets.reduce((sum, bucket) => sum + bucket.count, 0);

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

describe('eventFrequency', () => {
	it('counts the events a filter matches, in the bucket of today, with the empty days around it', async () => {
		const subjectId = randomUUID();
		for (const action of ['frequency.one', 'frequency.one', 'frequency.two']) {
			await recordEvent(db, {
				action,
				actor: { type: 'system', id: null },
				subjectType: 'frequency',
				subjectId
			});
		}
		const today = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;

		const all = (await eventFrequency(db, { subjectType: 'frequency', subjectId }))!;
		expect(all.unit).toBe('day');
		expect(total(all)).toBe(3);
		expect(all.buckets).toHaveLength(30);
		expect(all.buckets.at(-1)).toEqual({ start: today, count: 3 });
		expect(all.buckets.slice(0, -1).every((bucket) => bucket.count === 0)).toBe(true);

		const one = (await eventFrequency(db, {
			subjectType: 'frequency',
			subjectId,
			action: 'frequency.one'
		}))!;
		expect(total(one)).toBe(2);
	});

	it('counts an event of the current millisecond', async () => {
		const subjectId = randomUUID();
		await db.insert(auditEvent).values({
			action: 'frequency.now',
			actorType: 'system',
			subjectType: 'frequency',
			subjectId,
			at: sql`'2026-12-20T10:00:00.123456Z'::timestamptz`
		});

		const counted = (await eventFrequency(
			db,
			{ subjectType: 'frequency', subjectId },
			new Date('2026-12-20T10:00:00.123Z')
		))!;
		expect(total(counted)).toBe(1);
	});

	it('puts an hour of events in its own bucket when one day is asked for', async () => {
		const subjectId = randomUUID();
		await recordEvent(db, {
			action: 'frequency.hour',
			actor: { type: 'system', id: null },
			subjectType: 'frequency',
			subjectId
		});
		const now = new Date();
		const day = now.toISOString().slice(0, 10);

		const counted = (await eventFrequency(db, {
			subjectType: 'frequency',
			subjectId,
			from: new Date(`${day}T00:00:00.000Z`),
			to: new Date(`${day}T23:59:59.999Z`)
		}))!;
		expect(counted.unit).toBe('hour');
		expect(counted.buckets).toHaveLength(24);
		expect(counted.buckets[now.getUTCHours()]!.count).toBe(1);
	});
});
