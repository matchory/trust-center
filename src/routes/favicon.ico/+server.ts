import { error } from '@sveltejs/kit';
import { getBranding } from '#lib/server/content/branding.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

/** 302, not 308: browsers would keep a permanent redirect after the logo changes. */
export const GET: RequestHandler = async () => {
	const branding = await getBranding(getDb());
	if (!branding.logoStorageKey) error(404, 'Not found');

	return new Response(null, {
		status: 302,
		headers: { location: '/api/branding/logo', 'cache-control': 'public, max-age=3600' }
	});
};
