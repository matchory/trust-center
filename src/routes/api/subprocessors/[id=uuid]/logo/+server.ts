import { error } from '@sveltejs/kit';
import { getSubprocessorLogo, logoDigestVersion } from '#lib/server/content/subprocessors.ts';
import { serveThemeAsset, versionedCacheControl } from '#lib/server/content/theme-assets.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

/** A logo the portal does not show is staff-only and in no shared cache: it would name the vendor. */
export const GET: RequestHandler = async ({ params, url, locals }) => {
	const logo = await getSubprocessorLogo(getDb(), params.id, getConfig().locales);
	if (!logo || (!logo.shown && !locals.staff)) error(404, 'Not found');

	const version = logo.sha256 === null ? null : logoDigestVersion(logo.sha256);
	const cacheControl = logo.shown ? versionedCacheControl(url, version) : 'private, no-cache';
	return serveThemeAsset(logo.storageKey, logo.contentType, cacheControl);
};
