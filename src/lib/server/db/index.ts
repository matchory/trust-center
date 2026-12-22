import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

export type Db = PostgresJsDatabase<typeof schema>;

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
