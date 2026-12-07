import { error } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { getBranding } from '#lib/server/content/branding.ts';
import { securityTxt } from '#lib/server/content/security-txt.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

// A `+server.ts` is never wrapped by the root layout load, which is the only
// place an unprefixed URL is redirected to a locale, so this path answers
// as-is like `/robots.txt` does. RFC 9116 fixes the location; it cannot move.
export const GET: RequestHandler = async ({ setHeaders }) => {
	const { baseUrl, locales } = getConfig();
	const text = securityTxt({
		branding: await getBranding(getDb()),
		baseUrl,
		locales,
		now: new Date()
	});
	// Unset, or expired: RFC 9116 says an expired file must not be used.
	if (text === null) error(404, 'Not found');

	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=300, must-revalidate' });
	return new Response(text, {
		headers: {
			'content-type': 'text/plain; charset=utf-8',
			'x-content-type-options': 'nosniff'
		}
	});
};
