import { redirect } from '@sveltejs/kit';
import { desc, eq, sql } from 'drizzle-orm';
import { localizePath } from '#lib/i18n/locale.ts';
import { resolveAccess } from '#lib/server/access/resolve.ts';
import { grantedAnswers } from '#lib/server/access/your-answers.ts';
import { grantedDocumentList, heldBackDocumentList } from '#lib/server/access/your-documents.ts';
import { BUNDLE_MAX_BYTES } from '#lib/server/delivery/bundle.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { outstandingAgreements } from '#lib/server/access/agreements.ts';
import { activateGrants } from '#lib/server/nda/activation.ts';
import { agreementTitles } from '#lib/server/nda/names.ts';
import { acceptanceScopeSetting } from '#lib/server/nda/settings.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { ndaAcceptance, ndaTemplate, ndaTemplateVersion } from '#lib/server/db/schema/index.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	// Loads run in parallel, so the layout's guard does not stop this one.
	const requester = locals.requester;
	if (!requester) redirect(303, localizePath('/request', locals.locale));

	const db = getDb();
	// A grant whose documents no longer need the agreement it waited on starts here,
	// instead of waiting out its deadline.
	const { locales } = getConfig();
	const scope = await acceptanceScopeSetting.get(db);
	await activateGrants(db, requester.id, { scope, locales });
	const access = await resolveAccess(db, requester.id, { scope, locales });

	const [granted, held, answers, outstanding, records] = await Promise.all([
		grantedDocumentList(db, access, { locale: locals.locale }),
		heldBackDocumentList(db, access, { locale: locals.locale }),
		grantedAnswers(db, access, { locale: locals.locale }),
		outstandingAgreements(db, access, { locale: locals.locale }),
		db
			.select({
				acceptanceId: ndaAcceptance.id,
				acceptedAt: ndaAcceptance.acceptedAt,
				templateId: ndaTemplate.id,
				slug: ndaTemplate.slug,
				version: ndaTemplateVersion.version,
				ready: sql<boolean>`${ndaAcceptance.recordPdfKey} IS NOT NULL`
			})
			.from(ndaAcceptance)
			.innerJoin(ndaTemplateVersion, eq(ndaTemplateVersion.id, ndaAcceptance.versionId))
			.innerJoin(ndaTemplate, eq(ndaTemplate.id, ndaTemplateVersion.templateId))
			.where(eq(ndaAcceptance.requesterId, requester.id))
			.orderBy(desc(ndaAcceptance.acceptedAt))
	]);

	const titles = await agreementTitles(
		db,
		[...new Set(records.map((row) => row.templateId))],
		locals.locale
	);
	const acceptanceRecords = records.map((row) => ({
		...row,
		name: titles.get(row.templateId)!
	}));

	const { waiting, unavailable } = held;
	const ready = granted.documents.filter((row) => row.fileId !== null);
	const storedBytes = ready.reduce((sum, row) => sum + (row.sizeBytes ?? 0), 0);

	return {
		expiresAt: granted.expiresAt,
		endsTogether: granted.endsTogether && waiting.length === 0 && unavailable.length === 0,
		outstanding,
		records: acceptanceRecords,
		documents: granted.documents,
		answerCount: answers.count,
		waiting,
		unavailable,
		readyCount: ready.length,
		downloadAll: ready.length >= 2 && storedBytes <= BUNDLE_MAX_BYTES,
		bundleBusy: url.searchParams.get('bundle') === 'busy',
		bundleRunning: url.searchParams.get('bundle') === 'running',
		confirmed: url.searchParams.get('confirmed') === '1'
	};
};
