import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/**
 * A reference sheet, not a feature. This `load` throws 404 in a production
 * build, so the page is unreachable through the running app. That is a
 * runtime refusal, not a build-time exclusion: `import.meta.env.DEV` here only
 * dead-codes the branch inside *this* file, and SvelteKit still compiles
 * `+page.svelte` into its own chunk regardless — confirmed by building the
 * branch (`CI=1 pnpm build`) and grepping the output, where
 * `build/client/_app/immutable/nodes/*.js` contains this page's markup and
 * `.../entry/app.*.js` lists its route path in plaintext.
 *
 * Accepted anyway: the page holds no secrets, only dev-only markup and design
 * rationale, and the admin layout's `locals.staff` guard still applies above
 * this — the 404 is about the page not existing in a shipped console, not
 * about who may see it.
 */
export const load: PageServerLoad = () => {
	if (!import.meta.env.DEV) error(404, 'Not found');

	// The console's <title> is the breadcrumb's (AdminTopBar), and axe reads
	// the whole page when it checks the portal section of this sheet.
	return { breadcrumb: 'States sheet' };
};
