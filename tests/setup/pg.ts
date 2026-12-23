import { readFileSync } from 'node:fs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb } from '../../src/lib/server/db';

let container: StartedPostgreSqlContainer | undefined;

// Dependabot bumps the image in compose.dev.yaml, so the suite follows it.
const IMAGE = /^\s*image: (postgres:\S+)$/m.exec(readFileSync('compose.dev.yaml', 'utf8'))![1]!;

export async function setup() {
	container = await new PostgreSqlContainer(IMAGE).start();
	const url = container.getConnectionUri();
	process.env.TEST_DATABASE_URL = url;

	const { db, close } = createDb(url);
	await migrate(db, { migrationsFolder: './drizzle' });
	await close();
}

export async function teardown() {
	await container?.stop();
}
