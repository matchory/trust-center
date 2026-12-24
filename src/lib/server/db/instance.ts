import { getConfig } from '../config';
import { createDb, type Db } from './index';

/**
 * On `globalThis`: the dev server re-evaluates this module on every change, and each time would
 * leak a pool. The URL is kept so a changed `DATABASE_URL` is never answered by the old pool.
 */
const POOL = Symbol.for('trust-center.db.pool');
const holder = globalThis as typeof globalThis & {
	[POOL]?: { url: string } & ReturnType<typeof createDb>;
};

/** Opened lazily: `vite build` imports this without a database or a configured environment. */
export function getDb(): Db {
	const { databaseUrl: url, databasePoolMax } = getConfig();
	const current = holder[POOL];
	if (current?.url === url) return current.db;

	// Not awaited, so its failure is caught here: an unhandled rejection ends the process.
	current?.close().catch((cause: unknown) => {
		console.error(
			JSON.stringify({
				level: 'warn',
				scope: 'postgres',
				message: 'the previous connection pool did not end cleanly',
				error: cause instanceof Error ? cause.message : String(cause)
			})
		);
	});
	const next = { url, ...createDb(url, { max: databasePoolMax }) };
	holder[POOL] = next;
	return next.db;
}

/** The ended pool is kept: a late query fails, where a new pool would keep the process alive. */
export async function closeDb(): Promise<void> {
	await holder[POOL]?.close();
}
