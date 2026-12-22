import { getConfig } from '../config';
import { createDb, type Db } from './index';

let cached: Db | undefined;

/** Opened lazily: `vite build` imports this without a database or a configured environment. */
export function getDb(): Db {
	return (cached ??= createDb(getConfig().databaseUrl).db);
}
