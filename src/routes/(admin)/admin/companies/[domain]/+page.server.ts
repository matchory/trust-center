import { error } from '@sveltejs/kit';
import { companyDetail, COMPANY_DOMAIN } from '#lib/server/analytics/index.ts';
import { grantState } from '#lib/server/access/grants.ts';
import { documentTitles } from '#lib/server/audit/subject-names.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { m } from '#lib/paraglide/messages.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	if (!COMPANY_DOMAIN.test(params.domain)) error(404, 'Not found');

	const detail = await companyDetail(getDb(), params.domain.toLowerCase());
	const now = new Date();
	const titles = await documentTitles(
		getDb(),
		[...new Set(detail.downloads.map((download) => download.documentId))],
		locals.locale
	);

	// Field by field, not spread: `detail.acceptances` carries signatory names, and everything returned
	// here reaches the browser.
	return {
		breadcrumb: [
			...(locals.staff?.role === 'admin'
				? [{ label: m.nav_requesters(), path: '/admin/requesters' }]
				: []),
			{ label: detail.domain }
		],
		detail: {
			domain: detail.domain,
			requesters: detail.requesters,
			downloads: detail.downloads.map((download) => ({
				...download,
				name: titles.get(download.documentId) ?? download.slug
			})),
			grants: detail.grants.map((grant) => ({ ...grant, state: grantState(grant, now) }))
		},
		canGenerateReport: locals.staff?.role === 'admin'
	};
};
