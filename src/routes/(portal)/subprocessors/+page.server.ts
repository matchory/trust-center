import { error } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { listPublicSubprocessors } from '#lib/server/content/subprocessors.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { PORTAL_CACHE_CONTROL } from '#lib/portal/cache.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, parent, setHeaders }) => {
	const [{ sections }, { current, former }] = await Promise.all([
		parent(),
		listPublicSubprocessors(getDb(), {
			locale: locals.locale,
			defaultLocale: getConfig().defaultLocale
		})
	]);
	// An empty section is not a page (spec §6.1).
	if (!sections.includes('subprocessors')) error(404, 'Not found');

	setHeaders({ 'cache-control': PORTAL_CACHE_CONTROL });
	// The moment the list was split into current and former, so "since" and
	// "from" are decided by the same clock, and the hydrated page agrees.
	return { current, former, renderedAt: Date.now() };
};
