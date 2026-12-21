import { error } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { listPublicAnswers } from '#lib/server/content/answers.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { PORTAL_CACHE_CONTROL } from '#lib/portal/cache.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, parent, setHeaders }) => {
	const [{ sections }, groups] = await Promise.all([
		parent(),
		listPublicAnswers(getDb(), {
			locale: locals.locale,
			defaultLocale: getConfig().defaultLocale
		})
	]);
	// An empty section is not a page (spec §6.1).
	if (!sections.includes('faq')) error(404, 'Not found');

	setHeaders({ 'cache-control': PORTAL_CACHE_CONTROL });
	return { groups };
};
