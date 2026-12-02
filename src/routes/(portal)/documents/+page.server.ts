import { error } from '@sveltejs/kit';
import { getConfig } from '$lib/server/config';
import { listPortalDocuments } from '$lib/server/content/documents';
import { getDb } from '$lib/server/db/instance';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, parent, setHeaders }) => {
	// Before anything else: an empty section is not a page (spec §6.1).
	if (!(await parent()).sections.includes('documents')) error(404, 'Not found');

	const { defaultLocale } = getConfig();
	const categories = await listPortalDocuments(getDb(), {
		locale: locals.locale,
		defaultLocale
	});

	// Locale lives in the path, so this response varies by nothing a cache
	// cannot see. Short and revalidatable rather than long: an operator
	// publishing a new AVV expects it visible in seconds.
	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=60, must-revalidate' });

	return { categories };
};
