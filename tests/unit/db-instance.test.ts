import { afterEach, describe, expect, it, vi } from 'vitest';

let url = 'postgres://one';
vi.mock('../../src/lib/server/config', () => ({ getConfig: () => ({ databaseUrl: url }) }));

const closes: string[] = [];
const createDb = vi.fn((target: string) => ({
	db: { target } as never,
	close: async () => void closes.push(target)
}));
vi.mock('../../src/lib/server/db/index', () => ({
	createDb: (target: string) => createDb(target)
}));

afterEach(() => {
	delete (globalThis as Record<symbol, unknown>)[Symbol.for('trust-center.db.pool')];
	createDb.mockClear();
	closes.length = 0;
	url = 'postgres://one';
});

describe('getDb', () => {
	// What a dev server reload does: the module is evaluated again, and must
	// find the pool the last evaluation opened rather than open another.
	it('keeps one pool across fresh evaluations of the module', async () => {
		const first = (await import('../../src/lib/server/db/instance')).getDb();
		vi.resetModules();
		const second = (await import('../../src/lib/server/db/instance')).getDb();

		expect(second).toBe(first);
		expect(createDb).toHaveBeenCalledTimes(1);
	});

	it('ends the pool and opens another when the URL changes', async () => {
		const { getDb } = await import('../../src/lib/server/db/instance');
		getDb();
		url = 'postgres://two';
		const next = getDb() as unknown as { target: string };

		expect(next.target).toBe('postgres://two');
		await vi.waitFor(() => expect(closes).toEqual(['postgres://one']));
	});
});
