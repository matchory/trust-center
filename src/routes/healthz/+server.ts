import type { RequestHandler } from './$types';

/**
 * For an orchestrator's health check. `adapter-node` awaits `init` before it
 * listens, so any answer here means the configuration parsed, the storage
 * check passed and migrations ran.
 *
 * It does not query the database, on purpose: a check that fails while the
 * database is down has every replica restarted at once, which cures nothing
 * and turns an outage into a restart loop. A container that is up but cannot
 * reach Postgres is visible in its 500s and its logs, not in its health.
 *
 * Unprefixed, uncached and cookie-free, like `/robots.txt`; it renders no
 * page, so the root layout's locale redirect never reaches it.
 */
export const GET: RequestHandler = () =>
	new Response('ok\n', {
		headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
	});
