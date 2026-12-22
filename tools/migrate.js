#!/usr/bin/env node
// Does not import the application: this runs in the distroless image, which carries none of its source.
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

const url = process.env.DATABASE_URL;

if (!url) {
	console.error('DATABASE_URL is not set.');
	process.exit(1);
}

const client = postgres(url, { max: 1 });

try {
	await migrate(drizzle(client), { migrationsFolder: './drizzle' });
	console.log('migrations applied');
} finally {
	await client.end();
}
