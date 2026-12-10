#!/usr/bin/env node
// Run after restoring a database dump or moving to another database server
// (docs/self-hosting.md §6). Needs DATABASE_URL and nothing else, like
// tools/migrate.js, so it runs in the distroless image.
import postgres from 'postgres';
import { rebuildActivityIds } from './activity-ids.js';

const url = process.env.DATABASE_URL;

if (!url) {
	console.error('DATABASE_URL is not set.');
	process.exit(1);
}

const client = postgres(url, { max: 1, onnotice: () => {} });

try {
	const result = await rebuildActivityIds(client);
	if (result.status === 'absent') {
		console.log(
			'nothing to rebuild: this database predates the activity ids, and migration 0042 derives them from the restored events'
		);
	} else if (result.status === 'current') {
		console.log(`nothing to rebuild: the ids of all ${result.events} events fit this server`);
	} else {
		console.log(
			`rebuilt the activity ids of ${result.events} events; API consumers must start again without a cursor`
		);
	}
} finally {
	await client.end();
}
