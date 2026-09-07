import { error } from '@sveltejs/kit';
import { companyDetail } from '$lib/server/analytics';
import { renderReport } from '$lib/server/analytics/report';
import { requireAdminRole } from '$lib/server/admin/guard';
import { getBranding } from '$lib/server/content/branding';
import { getConfig } from '$lib/server/config';
import { getDb } from '$lib/server/db/instance';
import type { RequestHandler } from './$types';

// Same discipline as the page load this button sits on: an unvalidated
// segment would assemble a document about exactly the people who exercised
// erasure, since `requester.company_domain` is '' for every one of them.
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

export const GET: RequestHandler = async ({ params, locals }) => {
	// The guard lives here, not on the button. A missing button is an
	// affordance; this is the gate (spec §4).
	requireAdminRole(locals, 'Generating an access report is restricted to administrators.');
	if (!DOMAIN.test(params.domain)) error(404, 'Not found');

	const db = getDb();
	const config = getConfig();
	const domain = params.domain.toLowerCase();
	const generatedAt = new Date();

	const bytes = await renderReport({
		detail: await companyDetail(db, domain),
		organization: (await getBranding(db)).organizationName,
		generatedAt,
		baseUrl: config.baseUrl,
		fontDir: config.ndaFontDir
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
				// Personal data assembled per request. The admin area is noindex'd by
				// its layout, but a cache directive is what stops an intermediary
				// holding it.
				'cache-control': 'no-store'
			}
		}
	);
};
