import { redirect } from '@sveltejs/kit';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { localizePath } from '#lib/i18n/locale.ts';
import { grantedDocumentList, waitingDocumentList } from '#lib/server/access/your-documents.ts';
import { BUNDLE_MAX_BYTES } from '#lib/server/delivery/bundle.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { outstandingAgreements } from '#lib/server/nda/acceptance.ts';
import { acceptanceScope } from '#lib/server/nda/settings.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateTranslation,
	ndaTemplateVersion
} from '#lib/server/db/schema/index.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	// Loads run in parallel, so the layout's guard does not stop this one.
	const requester = locals.requester;
	if (!requester) redirect(303, localizePath('/request', locals.locale));

	const db = getDb();
	const config = getConfig();
	const granted = await grantedDocumentList(db, requester.id, {
		locale: locals.locale,
		locales: config.locales
	});

	const outstanding = await outstandingAgreements(db, requester.id, {
		locales: config.locales,
		locale: locals.locale,
		scope: await acceptanceScope(db)
	});

	const records = await db
		.select({
			acceptanceId: ndaAcceptance.id,
			acceptedAt: ndaAcceptance.acceptedAt,
			slug: ndaTemplate.slug,
			version: ndaTemplateVersion.version,
			name: ndaTemplateTranslation.name
		})
		.from(ndaAcceptance)
		.innerJoin(ndaTemplateVersion, eq(ndaTemplateVersion.id, ndaAcceptance.versionId))
		.innerJoin(ndaTemplate, eq(ndaTemplate.id, ndaTemplateVersion.templateId))
		.leftJoin(
			ndaTemplateTranslation,
			and(
				eq(ndaTemplateTranslation.templateId, ndaTemplate.id),
				eq(ndaTemplateTranslation.locale, locals.locale)
			)
		)
		.where(and(eq(ndaAcceptance.requesterId, requester.id), isNotNull(ndaAcceptance.recordPdfKey)))
		.orderBy(desc(ndaAcceptance.acceptedAt));

	const acceptanceRecords = records.map((row) => ({ ...row, name: row.name ?? row.slug }));

	const waiting =
		outstanding.length > 0
			? await waitingDocumentList(db, requester.id, {
					locale: locals.locale,
					granted: granted.documents
				})
			: [];

	const ready = granted.documents.filter((row) => row.fileId !== null);
	const storedBytes = ready.reduce((sum, row) => sum + (row.sizeBytes ?? 0), 0);

	return {
		expiresAt: granted.expiresAt,
		endsTogether: granted.endsTogether && waiting.length === 0,
		outstanding,
		records: acceptanceRecords,
		documents: granted.documents,
		waiting,
		readyCount: ready.length,
		downloadAll: ready.length >= 2 && storedBytes <= BUNDLE_MAX_BYTES,
		bundleBusy: url.searchParams.get('bundle') === 'busy'
	};
};
