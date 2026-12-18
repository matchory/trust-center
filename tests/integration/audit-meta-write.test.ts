import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { recordEvent, recordEvents } from '../../src/lib/server/audit';
import { DROPPED_KEYS_META_KEY, MetaKeyNotDeclared } from '../../src/lib/server/audit/meta-keys';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent } from '../../src/lib/server/db/schema';

// The write applies the declared meta keys: an undeclared key never reaches the stored row,
// by either writer, and outside production the write throws.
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

async function stored(subjectId: string) {
	return db.select().from(auditEvent).where(eq(auditEvent.subjectId, subjectId));
}

describe('an undeclared meta key at write time', () => {
	for (const [writer, write] of [
		['recordEvent', recordEvent],
		[
			'recordEvents',
			(target: Db, input: Parameters<typeof recordEvent>[1]) => recordEvents(target, [input])
		]
	] as const) {
		it(`is kept out of the row ${writer} stores, and the write is refused loudly`, async () => {
			const subjectId = randomUUID();
			const address = `person-${randomUUID()}@personal.example`;
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			try {
				await expect(
					write(db, {
						action: 'access_request.submitted',
						actor: { type: 'system', id: null },
						subjectType: 'access_request',
						subjectId,
						meta: { documentCount: 1, tiers: [], email: address }
					})
				).rejects.toThrow(MetaKeyNotDeclared);
			} finally {
				logged.mockRestore();
			}

			const rows = await stored(subjectId);
			expect(rows).toHaveLength(1);
			expect(rows[0]!.meta).toEqual({
				documentCount: 1,
				tiers: [],
				[DROPPED_KEYS_META_KEY]: ['email']
			});
			// `seq` is a bigint, which JSON cannot carry; the text is what is searched.
			const row = JSON.stringify(rows[0], (_, value) =>
				typeof value === 'bigint' ? String(value) : value
			);
			expect(row).not.toContain(address);
		});
	}
});
