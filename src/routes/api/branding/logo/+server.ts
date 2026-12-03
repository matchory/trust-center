import { getBranding } from '$lib/server/content/branding';
import { serveThemeAsset } from '$lib/server/content/theme-assets';
import { getDb } from '$lib/server/db/instance';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	const branding = await getBranding(getDb());
	return serveThemeAsset(branding.logoStorageKey, branding.logoContentType, 'public, max-age=3600');
};
