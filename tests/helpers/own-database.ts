import { randomBytes } from 'node:crypto';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { createDb, type Db } from '../../src/lib/server/db';

/** For a case that would leave the shared database unreadable, or too large, for the files after it. */
export async function ownDatabase(
	label: string
): Promise<{ url: string; db: Db; drop: () => Promise<void> }> {
	const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
	const name = `${label}_${randomBytes(6).toString('hex')}`;
	await admin.unsafe(`CREATE DATABASE "${name}"`);

	const target = new URL(process.env.TEST_DATABASE_URL!);
	target.pathname = `/${name}`;
	const url = target.toString();
	const { db, close } = createDb(url);
	await migrate(db, { migrationsFolder: './drizzle' });

	return {
		url,
		db,
		drop: async () => {
			await close();
			await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
			await admin.end();
		}
	};
}
