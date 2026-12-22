import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

// A runtime refusal only: the build still ships this page's chunk, so it must hold nothing secret.
export const load: PageServerLoad = () => {
	if (!import.meta.env.DEV) error(404, 'Not found');

	return { breadcrumb: 'States sheet' };
};
