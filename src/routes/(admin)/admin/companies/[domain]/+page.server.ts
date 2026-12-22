import { error } from '@sveltejs/kit';
import { companyDetail, COMPANY_DOMAIN } from '#lib/server/analytics/index.ts';
import { grantState } from '#lib/server/access/grants.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	if (!COMPANY_DOMAIN.test(params.domain)) error(404, 'Not found');

	const detail = await companyDetail(getDb(), params.domain.toLowerCase());
	const now = new Date();

	// Field by field, not spread: `detail.acceptances` carries signatory names, and everything returned
	// here reaches the browser.
	return {
		breadcrumb: detail.domain,
		detail: {
			domain: detail.domain,
			requesters: detail.requesters,
			downloads: detail.downloads,
			grants: detail.grants.map((grant) => ({ ...grant, state: grantState(grant, now) }))
		},
		canGenerateReport: locals.staff?.role === 'admin'
	};
};
