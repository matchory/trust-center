import { error } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { listPublicUpdates } from '#lib/server/content/updates.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, parent, setHeaders }) => {
	const [{ sections }, posts] = await Promise.all([
		parent(),
		listPublicUpdates(getDb(), {
			locale: locals.locale,
			defaultLocale: getConfig().defaultLocale
		})
	]);
	if (!sections.includes('updates')) error(404, 'Not found');

	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=60, must-revalidate' });
	return { posts };
};
