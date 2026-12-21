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
	// An empty section is not a page (spec §6.1).
	if (!sections.includes('documents')) error(404, 'Not found');

	// Filtered after the fetch rather than in the query: the cache key is the
	// URL either way, and the filter row needs the unfiltered counts. Only the
	// three known values count, so a hand-edited `?access=` cannot widen or
	// break anything; an unknown one is simply not there.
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

	// Locale lives in the path, so this response varies by nothing a cache
	// cannot see. Short and revalidatable rather than long: an operator
	// publishing a new AVV expects it visible in seconds.
	setHeaders({ 'cache-control': PORTAL_CACHE_CONTROL });

	// The public pack, offered here too, where a visitor looks for "download
	// everything": from the unfiltered list, as on the home page, so a tier
	// filter never changes what the archive holds.
	const packFiles = publicPackFiles(all);
	const packBytes = packFiles.reduce((sum, file) => sum + file.sizeBytes, 0);

	return {
		categories,
		tiers,
		active,
		publicPack: packFiles.length > 0 && packBytes <= BUNDLE_MAX_BYTES,
		// Set by the pack's route when its one slot is taken; the same for
		// everyone who follows that redirect, so the page stays cacheable per URL.
		packBusy: url.searchParams.get('pack') === 'busy'
	};
};
