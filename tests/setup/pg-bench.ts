import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { postgresServer, startMigrated } from './pg';

let container: StartedPostgreSqlContainer | undefined;

/** Postgres as it ships: with syncing off, as the tests run it, a write's cost means nothing. */
export async function setup() {
	container = await startMigrated(postgresServer());
	process.env.TEST_DATABASE_URL = container.getConnectionUri();
}

export async function teardown() {
	await container?.stop();
}
