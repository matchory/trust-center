import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { outstandingAgreements } from '#lib/server/nda/acceptance.ts';
import type { PageServerLoad } from './$types';

/**
 * What this requester still owes. Inside `/{locale}/access` deliberately: it is
 * the only subtree the requester cookie is scoped to, and the click-through
 * needs to know who is signing.
 */
export const load: PageServerLoad = async ({ locals }) => {
	// The layout guard already sent an anonymous visitor to the request form.
	// This is that guarantee restated for the type checker, not a second policy.
	const requester = locals.requester;
	if (!requester) redirect(303, localizePath('/request', locals.locale));

	const agreements = await outstandingAgreements(getDb(), requester.id, { locale: locals.locale });

	return { agreements };
};
