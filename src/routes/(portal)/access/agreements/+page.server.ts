import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { outstandingAgreements } from '#lib/server/access/agreements.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	const requester = locals.requester;
	if (!requester) redirect(303, localizePath('/request', locals.locale));

	const agreements = await outstandingAgreements(getDb(), requester.id, { locale: locals.locale });

	return { agreements };
};
