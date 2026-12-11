import { getConfig } from '#lib/server/config/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ setHeaders }) => {
	const { baseUrl } = getConfig();

	// The portal is meant to be found — that is the point of a trust center —
	// so crawling is allowed everywhere except the staff area and the endpoints
	// that only exist to be called by the app. Search results are not content:
	// they echo whatever a visitor typed, so no crawler should be indexing them
	// (the page also says noindex, but a disallowed URL is never fetched at all).
	// The public pack is a download, not a page: every fetch builds an archive
	// and records one download per file, so a crawler following the home page's
	// link would fill the audit log with downloads nobody made.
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
