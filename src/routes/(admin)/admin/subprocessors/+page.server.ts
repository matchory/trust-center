import { parseContentSegment } from '#lib/admin-types.ts';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { countryName, flagOf } from '#lib/countries.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listSubprocessorsForAdmin } from '#lib/server/content/subprocessors.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, expectedOrderFrom, staleOrder } from '#lib/server/ops/adapters/form.ts';
import { reorderSubprocessorsOp } from '#lib/server/ops/content/subprocessors.ts';
import type { Actions, PageServerLoad } from './$types';

// In the order `subprocessors.reorder` writes and the portal lists, so what a
// person drags is the order a visitor reads. The country is named here, in
// the console's language, so the page and its hydration agree on the name.
export const load: PageServerLoad = async ({ url, locals }) => {
	const { defaultLocale } = getConfig();
	return {
		segment: parseContentSegment(url.searchParams.get('segment')),
		subprocessors: (await listSubprocessorsForAdmin(getDb())).map((row) => ({
			id: row.id,
			slug: row.slug,
			name: row.name,
			legalEntity: row.legalEntity,
			domain: row.domain,
			logoUrl: row.logo?.url ?? null,
			country: `${flagOf(row.country)} ${countryName(row.country, locals.locale)}`.trim(),
			purpose: nameOf(namesFrom(row.translations, 'purpose'), locals.locale, defaultLocale),
			startedAt: row.startedAt,
			endedAt: row.endedAt,
			published: row.published,
			coverage: row.coverage,
			translatedLocales: row.translations.map((translation) => translation.locale)
		}))
	};
};

export const actions: Actions = {
	// The console posts the order it shows and the order it loaded
	// (`expectedOrder`): a move somebody else made since is refused as stale
	// rather than overwritten, and a row added or deleted since makes the ids
	// disagree with the list, which the operation refuses as a precondition.
	reorder: formAction(reorderSubprocessorsOp, {
		read: (form) => ({
			ids: form.getAll('id').map(String),
			expectedOrder: expectedOrderFrom(form)
		}),
		onFailure: staleOrder('ids'),
		fallbackField: 'ids'
	})
};
