import { redirect } from '@sveltejs/kit';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { localizePath } from '#lib/i18n/locale.ts';
import { grantedDocumentList, waitingDocumentList } from '#lib/server/access/your-documents.ts';
import { BUNDLE_MAX_BYTES } from '#lib/server/delivery/bundle.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { outstandingAgreements } from '#lib/server/nda/acceptance.ts';
import { activateGrants } from '#lib/server/nda/activation.ts';
import { agreementTitles } from '#lib/server/nda/names.ts';
import { acceptanceScope } from '#lib/server/nda/settings.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { ndaAcceptance, ndaTemplate, ndaTemplateVersion } from '#lib/server/db/schema/index.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	// The layout guard already sent an anonymous visitor to the request form.
	// This is that guarantee restated for the type checker, not a second policy.
	const requester = locals.requester;
	if (!requester) redirect(303, localizePath('/request', locals.locale));

	const db = getDb();
	const config = getConfig();

	// What a grant owes follows the current mapping (AGREEMENT-OWED-VS-GATE), so
	// an inert grant whose documents stopped requiring the agreement it waited on
	// owes nothing now. Activation runs on acceptance and at the decision; asked
	// here as well, such a grant starts its clock when its holder next looks,
	// instead of waiting out its deadline with nothing left to sign.
	await activateGrants(db, requester.id, {
		scope: await acceptanceScope(db),
		locales: config.locales
	});

	const granted = await grantedDocumentList(db, requester.id, {
		locale: locals.locale,
		locales: config.locales
	});

	// What they still owe. Without this a requester whose grant is waiting on an
	// acceptance lands here, sees an empty page, and has no way to learn that one
	// step is left — the approval mail is the only place it was ever said.
	const outstanding = await outstandingAgreements(db, requester.id, {
		locales: config.locales,
		locale: locals.locale,
		scope: await acceptanceScope(db)
	});

	// Listed whatever the state of their grants: a record is evidence of what
	// they signed, and it outlives the access it was signed for.
	const records = await db
		.select({
			acceptanceId: ndaAcceptance.id,
			acceptedAt: ndaAcceptance.acceptedAt,
			templateId: ndaTemplate.id,
			slug: ndaTemplate.slug,
			version: ndaTemplateVersion.version
		})
		.from(ndaAcceptance)
		.innerJoin(ndaTemplateVersion, eq(ndaTemplateVersion.id, ndaAcceptance.versionId))
		.innerJoin(ndaTemplate, eq(ndaTemplate.id, ndaTemplateVersion.templateId))
		.where(and(eq(ndaAcceptance.requesterId, requester.id), isNotNull(ndaAcceptance.recordPdfKey)))
		.orderBy(desc(ndaAcceptance.acceptedAt));

	// Named as the agreement page names them; the slug only keys the test ids.
	const titles = await agreementTitles(
		db,
		[...new Set(records.map((row) => row.templateId))],
		locals.locale
	);
	const acceptanceRecords = records.map((row) => ({
		...row,
		name: titles.get(row.templateId)!
	}));

	// Listed only while something is left to sign: these rows link to the
	// agreements page, and with nothing outstanding that page has nothing on it.
	const waiting =
		outstanding.length > 0
			? await waitingDocumentList(db, requester.id, {
					locale: locals.locale,
					granted: granted.documents
				})
			: [];

	// What `readyFileIds` zips: the rows with a file in this locale.
	const ready = granted.documents.filter((row) => row.fileId !== null);
	const storedBytes = ready.reduce((sum, row) => sum + (row.sizeBytes ?? 0), 0);

	return {
		expiresAt: granted.expiresAt,
		// A waiting document's access has not started, so it does not end on the
		// granted ones' date: with any listed, the date is when *some* end.
		endsTogether: granted.endsTogether && waiting.length === 0,
		outstanding,
		records: acceptanceRecords,
		documents: granted.documents,
		waiting,
		readyCount: ready.length,
		// The route refuses past the ceiling on the stamped sizes; the stored ones
		// are known here without stamping anything, and a link that answers 404
		// is worse than no link. A bundle within a few kilobytes of the ceiling
		// can still pass here and be refused there, and then the single
		// downloads are still on the page.
		downloadAll: ready.length >= 2 && storedBytes <= BUNDLE_MAX_BYTES,
		// Set by the archive route when it is already building as many as it may.
		bundleBusy: url.searchParams.get('bundle') === 'busy',
		// Set by the verify action when a request confirmation, not a sign-in
		// link, was used. Says only what is true for every outcome of the request.
		confirmed: url.searchParams.get('confirmed') === '1'
	};
};
