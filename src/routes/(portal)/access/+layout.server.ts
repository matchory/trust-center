import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals, url, setHeaders }) => {
	setHeaders({ 'cache-control': 'no-store' });

	const isVerify = url.pathname.endsWith('/access/verify');
	if (!locals.requester && !isVerify) {
		redirect(303, `${localizePath('/request', locals.locale)}?resume=1`);
	}

	return { requester: locals.requester };
};
