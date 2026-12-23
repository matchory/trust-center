import { error } from '@sveltejs/kit';
import { fontFaceKey } from '#lib/font-faces.ts';
import { getBranding } from '#lib/server/content/branding.ts';
import { serveThemeAsset, versionedCacheControl } from '#lib/server/content/theme-assets.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

/** The key is only compared with keys built from stored values, never used to build a path. */
export const GET: RequestHandler = async ({ params, url }) => {
	const face = (await getBranding(getDb())).fontFaces.find(
		(candidate) => fontFaceKey(candidate) === params.face
	);
	if (!face) error(404, 'Not found');

	return serveThemeAsset(
		face.storageKey,
		face.contentType,
		versionedCacheControl(url, face.sha256.slice(0, 12))
	);
};
