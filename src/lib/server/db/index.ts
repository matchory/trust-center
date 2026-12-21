import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

export type Db = PostgresJsDatabase<typeof schema>;

/**
 * A NOTICE from Postgres as one log line, in the shape every other line has.
 * postgres-js's default prints the whole notice object with `console.log`,
 * a dozen lines of fields per notice: the migrator alone wrote two such blocks
 * ("schema already exists, skipping") on every start.
 */
export function logNotice(notice: postgres.Notice): void {
	console.log(
		JSON.stringify({
			level: 'info',
			scope: 'postgres',
			code: notice.code,
			message: notice.message
		})
	);
}

export function createDb(
	url: string,
	{ max = 10 }: { max?: number } = {}
): { db: Db; close: () => Promise<void> } {
	const sql = postgres(url, { max, onnotice: logNotice });
	return { db: drizzle(sql, { schema }), close: () => sql.end() };
}

export { schema };
