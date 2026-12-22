import { randomBytes } from 'node:crypto';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { createDb } from '../../src/lib/server/db';

const PREFIX = 'trustcenter_e2e_';

const STALE_AFTER_MS = 12 * 60 * 60 * 1000;

/**
 * A live run has no connections while it builds, so age counts too, read from the directory's
 * mtime: Postgres records no creation time. No FORCE, so a connection made since the check wins.
 */
export async function sweepStaleE2eDatabases(
	admin: postgres.Sql,
	staleAfterMs: number = STALE_AFTER_MS
): Promise<string[]> {
	let stale: { datname: string }[];
	try {
		stale = await admin<{ datname: string }[]>`
			SELECT d.datname
			FROM pg_database d
			WHERE starts_with(d.datname, ${PREFIX})
				AND NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.datid = d.oid)
				AND (pg_stat_file('base/' || d.oid)).modification
					< now() - make_interval(secs => ${staleAfterMs / 1000})
		`;
	} catch (error) {
		console.warn('e2e: not sweeping stale databases:', (error as Error).message);
		return [];
	}

	const dropped: string[] = [];
	for (const { datname } of stale) {
		try {
			await admin.unsafe(`DROP DATABASE IF EXISTS "${datname.replaceAll('"', '""')}"`);
			dropped.push(datname);
		} catch {
			// In use after all — somebody connected since the check. Leave it.
		}
	}
	return dropped;
}

/** Awaited by the config: Playwright reads `webServer.env` before `globalSetup` runs. */
export async function provisionE2eDatabase(): Promise<string> {
	// Playwright may evaluate the config more than once in a run.
	const existing = process.env.E2E_DATABASE_URL;
	if (existing) return existing;

	const adminUrl = process.env.DATABASE_URL;
	if (!adminUrl) {
		throw new Error(
			'DATABASE_URL is not set. The e2e suite creates its own database inside the ' +
				'dev Postgres — run via `pnpm test:e2e`, which loads .env.'
		);
	}

	const name = `${PREFIX}${randomBytes(6).toString('hex')}`;
	const admin = postgres(adminUrl, { max: 1 });

	try {
		await sweepStaleE2eDatabases(admin);
		// CREATE DATABASE cannot run inside a transaction.
		await admin.unsafe(`CREATE DATABASE "${name}"`);
	} finally {
		await admin.end();
	}

	const url = new URL(adminUrl);
	url.pathname = `/${name}`;
	const databaseUrl = url.toString();

	const { db, close } = createDb(databaseUrl);
	try {
		await migrate(db, { migrationsFolder: './drizzle' });
	} finally {
		await close();
	}

	process.env.E2E_DATABASE_URL = databaseUrl;
	process.env.E2E_DATABASE_NAME = name;
	process.env.E2E_ADMIN_DATABASE_URL = adminUrl;

	// For the specs too: they open their own connections through this variable.
	process.env.DATABASE_URL = databaseUrl;

	return databaseUrl;
}
