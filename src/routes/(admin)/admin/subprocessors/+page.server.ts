import { parseContentSegment } from '#lib/admin-types.ts';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { countryName, flagOf } from '#lib/countries.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listSubprocessorsForAdmin } from '#lib/server/content/subprocessors.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, reorderOptions } from '#lib/server/ops/adapters/form.ts';
import { reorderSubprocessorsOp } from '#lib/server/ops/content/subprocessors.ts';
import type { Actions, PageServerLoad } from './$types';

// Countries are named on the server: the browser's names can differ and break hydration.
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
	reorder: formAction(reorderSubprocessorsOp, reorderOptions())
};
