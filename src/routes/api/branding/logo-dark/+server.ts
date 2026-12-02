import { error } from '@sveltejs/kit';
import { getBranding } from '$lib/server/content/branding';
import { getDb } from '$lib/server/db/instance';
import { getStorage, StorageObjectNotFound } from '$lib/server/storage';
import type { RequestHandler } from './$types';

/**
 * The logo shown on dark grounds; same reasoning as the light logo route: it goes
 * through the storage port, writes no audit event, and may be cached.
 */
export const GET: RequestHandler = async ({ setHeaders }) => {
	const branding = await getBranding(getDb());

	// A record with a key but no content type is incomplete, not a reason to
	// guess: sniffing an operator-supplied file is how an SVG becomes a script.
	if (!branding.darkLogoStorageKey || !branding.darkLogoContentType) error(404, 'Not found');

	let body: ReadableStream<Uint8Array>;
	try {
		body = await getStorage().stream(branding.darkLogoStorageKey);
	} catch (cause) {
		if (cause instanceof StorageObjectNotFound) error(404, 'Not found');
		throw cause;
	}

	setHeaders({ 'cache-control': 'public, max-age=3600' });
	return new Response(body, {
		headers: {
			'content-type': branding.darkLogoContentType,
			'x-content-type-options': 'nosniff'
		}
	});
};
