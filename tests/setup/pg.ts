import { readFileSync } from 'node:fs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb } from '../../src/lib/server/db';

let container: StartedPostgreSqlContainer | undefined;

// Read from compose.dev.yaml rather than repeated: that file is the copy
// Dependabot bumps, so the suite tests the Postgres development runs against.
const IMAGE = /^\s*image: (postgres:\S+)$/m.exec(readFileSync('compose.dev.yaml', 'utf8'))![1]!;

export async function setup() {
	// Durability off: the database is thrown away with the container, and a
	// suite that commits thousands of small transactions spends most of its
	// time waiting on fsync otherwise.
	container = await new PostgreSqlContainer(IMAGE)
		.withCommand([
			'postgres',
			'-c',
			'fsync=off',
			'-c',
			'synchronous_commit=off',
			'-c',
			'full_page_writes=off'
		])
		.start();
	const url = container.getConnectionUri();
	process.env.TEST_DATABASE_URL = url;

	const { db, close } = createDb(url);
	await migrate(db, { migrationsFolder: './drizzle' });
	await close();
}

export async function teardown() {
	await container?.stop();
}
