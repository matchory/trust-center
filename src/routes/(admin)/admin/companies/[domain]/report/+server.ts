import { error } from '@sveltejs/kit';
import { companyDetail, COMPANY_DOMAIN } from '#lib/server/analytics/index.ts';
import { renderReport } from '#lib/server/analytics/report.ts';
import { grantDisplayStates } from '#lib/server/access/display-state.ts';
import { grantState } from '#lib/server/access/grant-state.ts';
import { redirectForeignNavigation, requireAdminRole } from '#lib/server/admin/guard.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getBranding } from '#lib/server/content/branding.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const { params, locals } = event;
	const staff = requireAdminRole(
		locals,
		'Generating an access report is restricted to administrators.'
	);
	// An erased requester's `company_domain` is empty, so an unvalidated segment could report on exactly them.
	if (!COMPANY_DOMAIN.test(params.domain)) error(404, 'Not found');
	redirectForeignNavigation(event, `/admin/companies/${params.domain}`);

	const db = getDb();
	const config = getConfig();
	const domain = params.domain.toLowerCase();
	const generatedAt = new Date();
	const [detail, branding] = await Promise.all([companyDetail(db, domain), getBranding(db)]);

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

	return new Response(bytes as Uint8Array<ArrayBuffer>, {
		headers: {
			'content-type': 'application/pdf',
			'content-disposition': `attachment; filename="access-report-${domain}-${day}.pdf"`,
			'cache-control': 'no-store'
		}
	});
};
