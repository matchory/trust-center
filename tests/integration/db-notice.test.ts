import { sql } from 'drizzle-orm';
import { afterEach, expect, it, vi } from 'vitest';
import { createDb } from '../../src/lib/server/db';

afterEach(() => vi.restoreAllMocks());

it('logs a NOTICE from Postgres as one info line', async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	const log = vi.spyOn(console, 'log').mockImplementation(() => {});
	const { db, close } = createDb(url);
	try {
		await db.execute(sql`DO $$ BEGIN RAISE NOTICE 'already exists, skipping'; END $$`);
	} finally {
		await close();
	}

	expect(log).toHaveBeenCalledOnce();
	expect(JSON.parse(String(log.mock.calls[0]![0]))).toEqual({
		level: 'info',
		scope: 'postgres',
		code: '00000',
		message: 'already exists, skipping'
	});
});
