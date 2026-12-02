import { error } from '@sveltejs/kit';
import { getConfig } from '$lib/server/config';
import { listPublicSubprocessors } from '$lib/server/content/subprocessors';
import { getDb } from '$lib/server/db/instance';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, parent, setHeaders }) => {
	// Before anything else: an empty section is not a page (spec §6.1).
	if (!(await parent()).sections.includes('subprocessors')) error(404, 'Not found');

	const { current, former } = await listPublicSubprocessors(getDb(), {
		locale: locals.locale,
		defaultLocale: getConfig().defaultLocale
	});

	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=60, must-revalidate' });
	return { current, former };
};
