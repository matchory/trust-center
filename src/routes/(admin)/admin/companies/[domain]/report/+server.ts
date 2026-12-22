import { error } from '@sveltejs/kit';
import { companyDetail, COMPANY_DOMAIN } from '#lib/server/analytics/index.ts';
import { renderReport } from '#lib/server/analytics/report.ts';
import { grantDisplayStates } from '#lib/server/access/display-state.ts';
import { grantState } from '#lib/server/access/grants.ts';
import { requireAdminRole } from '#lib/server/admin/guard.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getBranding } from '#lib/server/content/branding.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, locals }) => {
	// The guard lives here, not on the button. A missing button is an
	// affordance; this is the gate (spec §4).
	const staff = requireAdminRole(
		locals,
		'Generating an access report is restricted to administrators.'
	);
	// Same discipline as the page load this button sits on, and the same
	// constant: an unvalidated segment would assemble a document about exactly
	// the people who exercised erasure, since `requester.company_domain` is ''
	// for every one of them.
	if (!COMPANY_DOMAIN.test(params.domain)) error(404, 'Not found');

	const db = getDb();
	const config = getConfig();
	const domain = params.domain.toLowerCase();
	const generatedAt = new Date();
	// `getBranding` needs nothing `companyDetail` produces, and `companyDetail`
	// is the slowest read on this branch (spec §7.1) — awaiting the two in series
	// would put a second round trip behind it for no reason.
	const [detail, branding] = await Promise.all([companyDetail(db, domain), getBranding(db)]);

	// This is the one artifact that names identified people and leaves the
	// building (spec §6.1: "if [the subsystem writes events,] the declaration
	// is part of the change" — this is that change). Counts only: a requester
	// count is company data, not personal data, and the report's own text is
	// not repeated into a column that can never be corrected.
	await recordEvent(db, {
		action: 'access_report.generated',
		actor: { type: 'staff', id: staff.id },
		subjectType: 'company',
		subjectId: domain,
		meta: {
			requesterCount: detail.requesters.length,
			grantCount: detail.grants.length,
			acceptanceCount: detail.acceptances.length,
			downloadCount: detail.downloads.length
		}
	});

	const bytes = await renderReport({
		detail,
		organization: branding.organizationName,
		generatedAt,
		baseUrl: config.baseUrl,
		fontDir: config.ndaFontDir,
		displayStates: await grantDisplayStates(
			db,
			detail.grants.map((grant) => ({ id: grant.id, state: grantState(grant, generatedAt) })),
			config.locales
		)
	});

	const day = generatedAt.toISOString().slice(0, 10);

	return new Response(
		// pdf-lib types its output as `Uint8Array<ArrayBufferLike>`, while
		// `BodyInit` admits only ArrayBuffer-backed views; pdf-lib never
		// allocates in a SharedArrayBuffer, so this narrows rather than
		// suppresses (precedent: delivery/serve.ts).
		bytes as Uint8Array<ArrayBuffer>,
		{
			headers: {
				'content-type': 'application/pdf',
				'content-disposition': `attachment; filename="access-report-${domain}-${day}.pdf"`,
				// Personal data assembled per request. Layout loads never run for a
				// `+server.ts` endpoint, so the admin layout's noindex affords this
				// response nothing — this header is the only thing stopping an
				// intermediary from holding a copy.
				'cache-control': 'no-store'
			}
		}
	);
};
