import { error } from '@sveltejs/kit';
import { companyDetail, COMPANY_DOMAIN } from '#lib/server/analytics/index.ts';
import { grantDisplayStates } from '#lib/server/access/display-state.ts';
import { grantState } from '#lib/server/access/grant-state.ts';
import { documentTitles } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { m } from '#lib/paraglide/messages.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	if (!COMPANY_DOMAIN.test(params.domain)) error(404, 'Not found');

	const db = getDb();
	const detail = await companyDetail(db, params.domain.toLowerCase());
	const now = new Date();
	const [titles, states] = await Promise.all([
		documentTitles(
			db,
			[...new Set(detail.downloads.map((download) => download.documentId))],
			locals.locale
		),
		grantDisplayStates(
			db,
			detail.grants.map((grant) => ({ id: grant.id, state: grantState(grant, now) })),
			getConfig().locales
		)
	]);

	// Field by field, not spread: `detail.acceptances` carries signatory names, and everything returned
	// here reaches the browser.
	return {
		breadcrumb: [
			...(locals.staff?.role === 'admin'
				? [{ label: m.nav_requesters(), path: '/admin/requesters' as const }]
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
			grants: detail.grants.map((grant) => ({ ...grant, state: states.get(grant.id)! }))
		},
		canGenerateReport: locals.staff?.role === 'admin'
	};
};
