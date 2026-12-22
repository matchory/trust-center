import { error } from '@sveltejs/kit';
import { DOCUMENT_TIERS } from '#lib/content-types.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listPortalDocuments } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { BUNDLE_MAX_BYTES, publicPackFiles } from '#lib/server/delivery/bundle.ts';
import { PORTAL_CACHE_CONTROL } from '#lib/portal/cache.ts';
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

	setHeaders({ 'cache-control': PORTAL_CACHE_CONTROL });

	const packFiles = publicPackFiles(all);
	const packBytes = packFiles.reduce((sum, file) => sum + file.sizeBytes, 0);

	return {
		categories,
		tiers,
		active,
		publicPack: packFiles.length > 0 && packBytes <= BUNDLE_MAX_BYTES,
		packBusy: url.searchParams.get('pack') === 'busy'
	};
};
