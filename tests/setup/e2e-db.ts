import { randomBytes } from 'node:crypto';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { createDb } from '../../src/lib/server/db';

const PREFIX = 'trustcenter_e2e_';

/**
 * Older than any e2e run lasts. A run killed before `globalTeardown` leaves its
 * database behind, and nothing else ever drops it (E2E-DB-LEAK).
 */
const STALE_AFTER_MS = 12 * 60 * 60 * 1000;

/**
 * Drops `trustcenter_e2e_*` databases that are both old and unused. Other
 * sessions on the same machine run e2e against the same dev Postgres, so the
 * criterion has to rule out a live run's database, and each half alone cannot:
 *
 * - No connections is not enough. Between provisioning (migrate, then close)
 *   and the server under test opening its pool, a live run's database has none
 *   for as long as `pnpm build` takes.
 * - Age is read from the modification time of the database's directory under
 *   `base/`. CREATE DATABASE writes that directory, and later writes only move
 *   the time forward, so a time older than the threshold proves the database
 *   was created at least that long ago. It works for every name ever minted,
 *   including runs on branches that carry no timestamp in the name. Postgres
 *   records no creation time of its own.
 *
 * The DROP carries no FORCE, so a connection that arrives between the check
 * and the drop makes Postgres refuse it rather than terminate somebody's run;
 * that database is skipped and swept on a later run. `pg_stat_file` needs a
 * superuser or `pg_read_server_files`, which the dev Postgres's owner has; a
 * role without it sweeps nothing rather than failing the run.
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
		// Names come from pg_database and match the prefix; the quoting is for
		// form's sake, since minted names are `[a-z0-9_]` only.
		try {
			await admin.unsafe(`DROP DATABASE IF EXISTS "${datname.replaceAll('"', '""')}"`);
			dropped.push(datname);
		} catch {
			// In use after all — somebody connected since the check. Leave it.
		}
	}
	return dropped;
}

/**
 * Gives the end-to-end suite its own database, so fixtures cannot accumulate
 * across runs. Phase 1 had three assertions rewritten because matching on a
 * fixture's display text broke on the second run against the shared dev
 * database; this removes the cause rather than the symptom.
 *
 * Deliberately NOT Testcontainers, unlike the integration suite. Playwright
 * interpolates `webServer.env` while the config module is evaluated, which is
 * strictly before `globalSetup` runs — so a URL minted in `globalSetup` can
 * never reach the server under test. Creating a database inside the dev
 * Postgres that e2e already depends on (the dev IdP shares its compose stack)
 * lets the config await it at load time, which makes the ordering moot.
 */
export async function provisionE2eDatabase(): Promise<string> {
	// Playwright may evaluate the config more than once in a run. Minting a
	// second database would leave the first orphaned and running.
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
		// CREATE DATABASE cannot run inside a transaction, hence `unsafe`. The
		// name is generated here and never derived from input.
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
	// The admin connection is kept under its own name because DATABASE_URL is
	// about to stop pointing at a database we are allowed to drop.
	process.env.E2E_ADMIN_DATABASE_URL = adminUrl;

	// Redirected for the whole run, not just for the server under test. Specs
	// that open their own connection — auth.spec.ts reads audit_event, and
	// security.spec.ts seeds document fixtures — resolve it through this
	// variable, and would otherwise assert against the dev database while the
	// app wrote to the disposable one. Workers are forked after the config is
	// evaluated, so they inherit this.
	process.env.DATABASE_URL = databaseUrl;

	return databaseUrl;
}
