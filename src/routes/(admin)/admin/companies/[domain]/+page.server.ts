import { error } from '@sveltejs/kit';
import { companyDetail, COMPANY_DOMAIN } from '#lib/server/analytics/index.ts';
import { grantDisplayStates } from '#lib/server/access/display-state.ts';
import { grantState } from '#lib/server/access/grants.ts';
import { nameOf } from '#lib/admin/names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { m } from '#lib/paraglide/messages.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	if (!COMPANY_DOMAIN.test(params.domain)) error(404, 'Not found');

	const db = getDb();
	const detail = await companyDetail(db, params.domain.toLowerCase());
	const now = new Date();
	const { defaultLocale } = getConfig();
	const documents = new Map(
		detail.downloads.length > 0
			? (await listDocumentsForAdmin(getDb())).map((doc) => [doc.id, doc])
			: []
	);
	const states = await grantDisplayStates(
		db,
		detail.grants.map((grant) => ({ id: grant.id, state: grantState(grant, now) })),
		getConfig().locales
	);

	// Listed field by field rather than spread, so that what this page ships is
	// a decision somebody made instead of whatever `companyDetail` happens to
	// return. `detail.acceptances` is the omission that matters: a load's return
	// value is serialised to the browser whether a component reads it or not,
	// this page renders no acceptance panel, and an acceptance carries a typed
	// signatory name and a template hash. Those belong in the report, which is
	// rendered server-side and gated to an admin (spec §4).
	return {
		// No section of its own: it leads back to the people, whose list only an
		// admin may open.
		breadcrumb: [
			...(locals.staff?.role === 'admin'
				? [{ label: m.nav_requesters(), path: '/admin/requesters' }]
				: []),
			{ label: detail.domain }
		],
		detail: {
			domain: detail.domain,
			requesters: detail.requesters,
			// By title in the reader's locale, as the insights page names them;
			// `slug` is the report's name for it, in the default locale.
			downloads: detail.downloads.map((download) => {
				const doc = documents.get(download.documentId);
				return {
					...download,
					name: (doc && nameOf(doc.titles, locals.locale, defaultLocale)) ?? download.slug
				};
			}),
			// Derived here rather than in the component: `grantState()` is
			// server-only, and it is the single source of truth for whether a grant
			// is live. Rendering a bare `expires_at` instead let an expired grant
			// read as live — on the very screen an operator checks the report
			// against.
			grants: detail.grants.map((grant) => ({ ...grant, state: states.get(grant.id)! }))
		},
		// The report leaves the building under the organisation's name, so an
		// approver may read this page but not generate one (spec §4).
		canGenerateReport: locals.staff?.role === 'admin'
	};
};
