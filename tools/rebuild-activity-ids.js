#!/usr/bin/env node
import postgres from 'postgres';
import { LOCK_TIMEOUT_SECONDS, rebuildActivityIds } from './activity-ids.js';

const url = process.env.DATABASE_URL;

if (!url) {
	console.error('DATABASE_URL is not set.');
	process.exit(1);
}

// For a database put back to an earlier moment: its ids fit, but cursors issued since are wrong.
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
	// 55P03 is lock_not_available.
	if (/** @type {{ code?: string }} */ (cause).code !== '55P03') throw cause;
	console.error(
		`could not lock the audit log within ${LOCK_TIMEOUT_SECONDS} seconds, and changed nothing: stop the application, or run this again`
	);
	process.exitCode = 1;
} finally {
	await client.end();
}
