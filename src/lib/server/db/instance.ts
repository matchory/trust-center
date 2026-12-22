import { getConfig } from '../config';
import { createDb, type Db } from './index';

/**
 * Held on `globalThis` rather than in a module variable. The dev server
 * evaluates this module again whenever it or anything it imports changes, and
 * a module variable starts out empty each time: every evaluation opened a fresh
 * pool of up to ten connections and nothing ended the old one. A day of editing
 * held a hundred idle connections, and the dev server and the e2e suite, which
 * share one Postgres, were then refused with "too many clients". An
 * `import.meta.hot.dispose` hook that ended the old pool was tried and still
 * leaked a pool per reload; keeping the one pool for the process is the fix.
 * In production the module is evaluated once and this changes nothing.
 *
 * The URL is kept beside the pool. A pool that outlives its module can outlive
 * the configuration it was opened from, and a different `DATABASE_URL` must
 * not be answered silently by the old database: the old pool is ended and a
 * new one opened.
 */
const POOL = Symbol.for('trust-center.db.pool');
const holder = globalThis as typeof globalThis & {
	[POOL]?: { url: string } & ReturnType<typeof createDb>;
};

/**
 * Instantiated lazily so importing this module never opens a database
 * connection (or requires a configured environment) at import time —
 * `vite build` must not need runtime secrets or a reachable database.
 */
export function getDb(): Db {
	const url = getConfig().databaseUrl;
	const current = holder[POOL];
	if (current?.url === url) return current.db;

	// Not awaited: `end()` lets queries already running on the old pool finish,
	// and the caller asking for the new database need not wait for them.
	// Nobody awaits it, so its failure is caught here: a rejection with no
	// handler ends the process.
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
	const next = { url, ...createDb(url) };
	holder[POOL] = next;
	return next.db;
}
