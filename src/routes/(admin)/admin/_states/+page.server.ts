import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/**
 * A reference sheet, not a feature. `import.meta.env.DEV` is statically
 * replaced at build time, so the branch is eliminated and the page's markup is
 * tree-shaken out of a production bundle rather than merely being refused at
 * runtime.
 *
 * The admin layout's `locals.staff` guard still applies above this; the 404 is
 * about the page not existing in a shipped console, not about who may see it.
 */
export const load: PageServerLoad = () => {
	if (!import.meta.env.DEV) error(404, 'Not found');

	return {};
};
