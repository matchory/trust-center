import type { RequestHandler } from './$types';

/** No database query: failing while Postgres is down would restart every replica at once. */
export const GET: RequestHandler = () =>
	new Response('ok\n', {
		headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
	});
