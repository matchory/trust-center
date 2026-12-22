import { afterEach, describe, expect, it, vi } from 'vitest';

let url = 'postgres://one';
vi.mock('../../src/lib/server/config', () => ({ getConfig: () => ({ databaseUrl: url }) }));

const closes: string[] = [];
let closeFails = false;
const createDb = vi.fn((target: string) => ({
	db: { target } as never,
	close: async () => {
		closes.push(target);
		if (closeFails) throw new Error('connection reset');
	}
}));
vi.mock('../../src/lib/server/db/index', () => ({
	createDb: (target: string) => createDb(target)
}));

afterEach(() => {
	delete (globalThis as Record<symbol, unknown>)[Symbol.for('trust-center.db.pool')];
	createDb.mockClear();
	closes.length = 0;
	closeFails = false;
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

	// Nobody awaits the old pool, so a rejection had no handler, and Node ends
	// the process on one. Vitest fails this file on it, too.
	it('logs an old pool that does not end cleanly, without its address', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const { getDb } = await import('../../src/lib/server/db/instance');
			getDb();
			closeFails = true;
			url = 'postgres://two';
			getDb();

			await vi.waitFor(() => expect(logged).toHaveBeenCalledTimes(1));
			const line = String(logged.mock.calls[0]![0]);
			expect(JSON.parse(line)).toMatchObject({ level: 'warn', error: 'connection reset' });
			expect(line).not.toContain('postgres://');
		} finally {
			logged.mockRestore();
		}
	});
});
