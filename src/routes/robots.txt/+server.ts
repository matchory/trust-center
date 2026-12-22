import { getConfig } from '#lib/server/config/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ setHeaders }) => {
	const { baseUrl } = getConfig();

	const body = [
		'User-agent: *',
		'Disallow: /admin',
		'Disallow: /api',
		'Disallow: /auth',
		'Disallow: /search',
		'Disallow: /*/search',
		'Disallow: /*/documents/pack',
		'',
		`Sitemap: ${baseUrl}/sitemap.xml`,
		''
	].join('\n');

	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=3600, must-revalidate' });
	return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
};
