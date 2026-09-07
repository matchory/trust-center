import { error } from '@sveltejs/kit';
import { companyDetail } from '$lib/server/analytics';
import { getDb } from '$lib/server/db/instance';
import type { PageServerLoad } from './$types';

// A domain is a path segment here, so it is validated rather than trusted: an
// empty one would match the erased requesters whose company_domain is ''.
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

export const load: PageServerLoad = async ({ params, locals }) => {
	if (!DOMAIN.test(params.domain)) error(404, 'Not found');

	return {
		detail: await companyDetail(getDb(), params.domain.toLowerCase()),
		// The report leaves the building under the organisation's name, so an
		// approver may read this page but not generate one (spec §4).
		canGenerateReport: locals.staff?.role === 'admin'
	};
};
