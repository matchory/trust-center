import { error } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { getBranding } from '#lib/server/content/branding.ts';
import { securityTxt } from '#lib/server/content/security-txt.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ setHeaders }) => {
	const { baseUrl, locales } = getConfig();
	const text = securityTxt({
		branding: await getBranding(getDb()),
		baseUrl,
		locales,
		now: new Date()
	});
	// RFC 9116: an expired file must not be used.
	if (text === null) error(404, 'Not found');

	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=300, must-revalidate' });
	return new Response(text, {
		headers: {
			'content-type': 'text/plain; charset=utf-8',
			'x-content-type-options': 'nosniff'
		}
	});
};
