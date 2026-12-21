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
 */
const holder = globalThis as typeof globalThis & { __tcDb?: Db };

/**
 * Instantiated lazily so importing this module never opens a database
 * connection (or requires a configured environment) at import time —
 * `vite build` must not need runtime secrets or a reachable database.
 */
export function getDb(): Db {
	return (holder.__tcDb ??= createDb(getConfig().databaseUrl).db);
}
