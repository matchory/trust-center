import { readFileSync } from 'node:fs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb } from '../../src/lib/server/db';

let containers: StartedPostgreSqlContainer[] = [];

// Dependabot bumps the image in compose.dev.yaml, so the suite follows it.
const IMAGE = /^\s*image: (postgres:\S+)$/m.exec(readFileSync('compose.dev.yaml', 'utf8'))![1]!;

export const postgresServer = () => new PostgreSqlContainer(IMAGE);

// Nothing here outlives the run, so nothing is flushed to disk; every worker holds pools of its own.
const unsyncedServer = () =>
	postgresServer()
		.withCommand([
			'postgres',
			'-c',
			'fsync=off',
			'-c',
			'synchronous_commit=off',
			'-c',
			'full_page_writes=off',
			'-c',
			'max_connections=1000'
		])
		.withTmpFs({ '/var/lib/postgresql': 'rw' });

export async function startMigrated(
	server: PostgreSqlContainer
): Promise<StartedPostgreSqlContainer> {
	const container = await server.start();
	const { db, close } = createDb(container.getConnectionUri());
	await migrate(db, { migrationsFolder: './drizzle' });
	await close();
	return container;
}

/**
 * Two servers. The audit readers see only rows below the oldest transaction open anywhere on a
 * server, in any of its databases, so the files that count on that horizon get a server to
 * themselves and run one after another (`vitest.integration.config.ts`).
 */
export async function setup() {
	containers = await Promise.all([
		startMigrated(unsyncedServer()),
		startMigrated(unsyncedServer())
	]);
	process.env.TEST_DATABASE_TEMPLATE_URL = containers[0]!.getConnectionUri();
	process.env.TEST_DATABASE_HORIZON_URL = containers[1]!.getConnectionUri();
}

export async function teardown() {
	await Promise.all(containers.map((container) => container.stop()));
}
