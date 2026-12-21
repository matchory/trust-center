import { error } from '@sveltejs/kit';
import { getSubprocessorLogo, logoDigestVersion } from '#lib/server/content/subprocessors.ts';
import { serveThemeAsset, versionedCacheControl } from '#lib/server/content/theme-assets.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

/**
 * A subprocessor's stored logo, from this server, so the portal's CSP names no
 * vendor's site and no visitor's browser ever asks one. Served as a branding
 * logo is (`serveThemeAsset`): the type read from the bytes, `nosniff`, and
 * the stored-bytes CSP, whose sandbox keeps an SVG's script from running when
 * the address is opened directly; pages only ever embed it as an `<img>`.
 *
 * A published subprocessor's logo is public and cached as the branding logos
 * are, for good at its current version. An unpublished one's is the console's
 * alone: staff only, and kept by no shared cache, so a draft vendor is not
 * told to anyone who guesses its address.
 */
export const GET: RequestHandler = async ({ params, url, locals }) => {
	const logo = await getSubprocessorLogo(getDb(), params.id);
	if (!logo || (!logo.published && !locals.staff)) error(404, 'Not found');

	const version = logo.sha256 === null ? null : logoDigestVersion(logo.sha256);
	const cacheControl = logo.published ? versionedCacheControl(url, version) : 'private, no-cache';
	return serveThemeAsset(logo.storageKey, logo.contentType, cacheControl);
};
