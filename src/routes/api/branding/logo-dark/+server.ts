import { getBranding } from '#lib/server/content/branding.ts';
import { serveThemeAsset } from '#lib/server/content/theme-assets.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

/** The logo shown on dark grounds. */
export const GET: RequestHandler = async () => {
	const branding = await getBranding(getDb());
	return serveThemeAsset(
		branding.darkLogoStorageKey,
		branding.darkLogoContentType,
		'public, max-age=3600'
	);
};
