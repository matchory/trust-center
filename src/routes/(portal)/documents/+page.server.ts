import { error } from '@sveltejs/kit';
import { DOCUMENT_TIERS } from '#lib/content-types.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listPortalDocuments } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, parent, setHeaders, url }) => {
	const { defaultLocale } = getConfig();
	const [{ sections }, all] = await Promise.all([
		parent(),
		listPortalDocuments(getDb(), {
			locale: locals.locale,
			defaultLocale
		})
	]);
	if (!sections.includes('documents')) error(404, 'Not found');

	const requested = new Set(url.searchParams.getAll('access'));
	const active = DOCUMENT_TIERS.filter((tier) => requested.has(tier));

	const documents = all.flatMap((category) => category.documents);
	const tiers = DOCUMENT_TIERS.map((tier) => ({
		tier,
		count: documents.filter((item) => item.tier === tier).length
	})).filter((item) => item.count > 0);

	const categories =
		active.length === 0
			? all
			: all
					.map((category) => ({
						...category,
						documents: category.documents.filter((item) => active.includes(item.tier))
					}))
					.filter((category) => category.documents.length > 0);

	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=60, must-revalidate' });

	return {
		categories,
		tiers,
		active
	};
};
