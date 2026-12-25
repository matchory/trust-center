import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { resolveAccess } from '#lib/server/access/resolve.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { outstandingAgreements } from '#lib/server/access/agreements.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	const requester = locals.requester;
	if (!requester) redirect(303, localizePath('/request', locals.locale));

	const db = getDb();
	const access = await resolveAccess(db, requester.id, { locales: getConfig().locales });
	const agreements = await outstandingAgreements(db, access, { locale: locals.locale });

	return { agreements };
};
