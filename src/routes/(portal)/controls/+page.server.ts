import { error } from '@sveltejs/kit';
import { getConfig } from '$lib/server/config';
import { listPublicControlGroups } from '$lib/server/content/controls';
import { getDb } from '$lib/server/db/instance';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, parent, setHeaders }) => {
	// Before anything else: an empty section is not a page (spec §6.1).
	if (!(await parent()).sections.includes('controls')) error(404, 'Not found');

	const groups = await listPublicControlGroups(getDb(), {
		locale: locals.locale,
		defaultLocale: getConfig().defaultLocale
	});

	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=60, must-revalidate' });
	return { groups };
};
