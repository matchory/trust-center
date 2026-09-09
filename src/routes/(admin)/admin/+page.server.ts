import { localizePath } from '$lib/i18n/locale';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

// The analytics panels moved to /admin/insights (spec §9.8); the Overview that
// will own this path arrives in phase 3 (spec §8). A redirect rather than a
// placeholder screen: an empty page is a promise the console does not keep,
// and both the org-block link and the OIDC callback land here.
//
// localizePath, not resolve: every admin URL is locale-prefixed and
// `/de/admin` is not a route id (see src/hooks.ts).
export const load: PageServerLoad = async ({ locals }) => {
	redirect(303, localizePath('/admin/insights', locals.locale));
};
