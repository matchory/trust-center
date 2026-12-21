import { error } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { listPublicControlGroups } from '#lib/server/content/controls.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { PORTAL_CACHE_CONTROL } from '#lib/portal/cache.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, parent, setHeaders }) => {
	const [{ sections }, all] = await Promise.all([
		parent(),
		listPublicControlGroups(getDb(), {
			locale: locals.locale,
			defaultLocale: getConfig().defaultLocale
		})
	]);
	// An empty section is not a page (spec §6.1).
	if (!sections.includes('controls')) error(404, 'Not found');

	const groups = all.map((group) => ({
		...group,
		hasEvidence: group.controls.some((item) => item.evidence.length > 0)
	}));

	setHeaders({ 'cache-control': PORTAL_CACHE_CONTROL });
	return { groups };
};
