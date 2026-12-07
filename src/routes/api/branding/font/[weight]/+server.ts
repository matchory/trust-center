import { error } from '@sveltejs/kit';
import { FONT_WEIGHTS } from '#lib/content-types.ts';
import { getBranding } from '#lib/server/content/branding.ts';
import { serveThemeAsset } from '#lib/server/content/theme-assets.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

/**
 * The stylesheet's URL carries the file's hash, so a replaced font is a new
 * URL and this response can be cached for good.
 */
export const GET: RequestHandler = async ({ params }) => {
	const weight = FONT_WEIGHTS.find((candidate) => candidate === params.weight);
	if (!weight) error(404, 'Not found');

	const font = (await getBranding(getDb())).fonts[weight];
	return serveThemeAsset(
		font?.storageKey,
		font?.contentType,
		'public, max-age=31536000, immutable'
	);
};
