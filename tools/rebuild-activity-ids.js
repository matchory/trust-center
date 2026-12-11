#!/usr/bin/env node
// Run after restoring a database dump or moving to another database server
// (docs/self-hosting.md §6). Needs DATABASE_URL and nothing else, like
// tools/migrate.js, so it runs in the distroless image.
import postgres from 'postgres';
import { LOCK_TIMEOUT_SECONDS, rebuildActivityIds } from './activity-ids.js';

const url = process.env.DATABASE_URL;

if (!url) {
	console.error('DATABASE_URL is not set.');
	process.exit(1);
}

// For a database put back to an earlier moment (docs/self-hosting.md §6): the
// ids fit, so nothing would be rewritten, and the cursors issued since that
// moment are wrong all the same.
const force = process.argv.includes('--force');

const client = postgres(url, { max: 1, onnotice: () => {} });

try {
	const result = await rebuildActivityIds(client, { force });
	if (result.status === 'absent') {
		console.log(
			'nothing to rebuild: this database predates the activity ids, and migration 0043 derives them from the restored events'
		);
	} else if (result.status === 'current') {
		console.log(
			`nothing to rebuild: the ids of all ${result.events} events fit this server (--force rebuilds them anyway)`
		);
	} else {
		console.log(
			`rebuilt the activity ids of ${result.events} events; cursors issued before this are refused, and API consumers must start again without one`
		);
	}
} catch (cause) {
	// 55P03 is lock_not_available: the lock timeout, which is the rebuild
	// declining to queue the application's audit writes behind itself.
	if (/** @type {{ code?: string }} */ (cause).code !== '55P03') throw cause;
	console.error(
		`could not lock the audit log within ${LOCK_TIMEOUT_SECONDS} seconds, and changed nothing: stop the application, or run this again`
	);
	process.exitCode = 1;
} finally {
	await client.end();
}
