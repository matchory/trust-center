import { error } from '@sveltejs/kit';
import { getBranding } from '#lib/server/content/branding.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

/**
 * Browsers ask for `/favicon.ico` on their own, on every page that names no
 * icon: the console and the error pages. The portal's own `<link rel="icon">`
 * points at the operator's logo, so this sends the same request there. A 302
 * rather than a 308: the logo can be replaced or removed, and a permanent
 * redirect would outlive it in every browser that saw it.
 *
 * With no logo it is the plain 404 it always was.
 */
export const GET: RequestHandler = async () => {
	const branding = await getBranding(getDb());
	if (!branding.logoStorageKey) error(404, 'Not found');

	// Built rather than thrown, so the cache header is certain to travel with
	// it; the logo itself is cached for the same hour.
	return new Response(null, {
		status: 302,
		headers: { location: '/api/branding/logo', 'cache-control': 'public, max-age=3600' }
	});
};
