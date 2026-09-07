import { error } from '@sveltejs/kit';
import { companyDetail, COMPANY_DOMAIN } from '$lib/server/analytics';
import { grantState } from '$lib/server/access/grants';
import { getDb } from '$lib/server/db/instance';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	if (!COMPANY_DOMAIN.test(params.domain)) error(404, 'Not found');

	const detail = await companyDetail(getDb(), params.domain.toLowerCase());
	const now = new Date();

	return {
		detail: {
			...detail,
			// Derived here rather than in the component: `grantState()` is
			// server-only, and it is the single source of truth for whether a grant
			// is live. Rendering a bare `expires_at` instead let an expired grant
			// read as live — on the very screen an operator checks the report
			// against.
			grants: detail.grants.map((grant) => ({ ...grant, state: grantState(grant, now) }))
		},
		// The report leaves the building under the organisation's name, so an
		// approver may read this page but not generate one (spec §4).
		canGenerateReport: locals.staff?.role === 'admin'
	};
};
