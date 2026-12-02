import { error } from '@sveltejs/kit';
import { getConfig } from '$lib/server/config';
import { listPublicControlGroups } from '$lib/server/content/controls';
import { getDb } from '$lib/server/db/instance';
import { isShownControl } from '$lib/portal/words';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, parent, setHeaders }) => {
	// Before anything else: an empty section is not a page (spec §6.1).
	if (!(await parent()).sections.includes('controls')) error(404, 'Not found');

	const all = await listPublicControlGroups(getDb(), {
		locale: locals.locale,
		defaultLocale: getConfig().defaultLocale
	});

	// A control that does not apply is neither shown nor counted (spec §5.5), and
	// a group left with none is not a section. The counts are taken from what is
	// shown, so "{n} of {m} in place" can reach "m of m".
	const groups = all.flatMap((group) => {
		const controls = group.controls.flatMap((item) =>
			isShownControl(item.status) ? [{ ...item, status: item.status }] : []
		);
		if (controls.length === 0) return [];
		return [
			{
				...group,
				controls,
				inPlace: controls.filter((item) => item.status === 'implemented').length,
				hasEvidence: controls.some((item) => item.evidence.length > 0)
			}
		];
	});

	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=60, must-revalidate' });
	return { groups };
};
