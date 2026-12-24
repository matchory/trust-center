import { error } from '@sveltejs/kit';
import { utcDay } from '#lib/format.ts';
import { localizePath, readableIn } from '#lib/i18n/locale.ts';
import { subjectHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getCertificationForAdmin } from '#lib/server/content/certifications.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { listOwners } from '#lib/server/content/owners.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	changedIn,
	formAction,
	landOn,
	removeTranslationAction,
	saveAction,
	textOrNull,
	translationFailure,
	translationsFromForm,
	versionAfter,
	type SaveStep,
	numberOrNull
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteCertificationOp,
	markCertificationReviewed,
	deleteCertificationTranslationOp,
	setCertificationTranslations,
	updateCertificationOp
} from '#lib/server/ops/content/certifications.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const item = await getCertificationForAdmin(db, params.id);
	if (!item) error(404, 'Certification not found');

	const [documents, owners, history] = await Promise.all([
		listDocumentsForAdmin(db),
		listOwners(db, item.ownerStaffId, { contributors: false }),
		subjectHistory(db, 'certification', params.id)
	]);
	const { baseUrl, locales, defaultLocale } = getConfig();
	const portalPath = `${localizePath('/', locals.locale)}#certification-${item.slug}`;
	const shownIn = readableIn(
		item.translations.map((translation) => translation.locale),
		locales,
		defaultLocale
	);
	return {
		certification: item,
		breadcrumb: item.framework,
		documents,
		owners,
		history,
		portalHref: item.published && shownIn.includes(locals.locale) ? portalPath : null,
		address: new URL(portalPath, baseUrl).href
	};
};

const isMeta = (name: string) =>
	[
		'slug',
		'framework',
		'issuer',
		'validFrom',
		'validUntil',
		'certificateDocumentId',
		'ownerStaffId',
		'reviewIntervalDays'
	].includes(name);

export const actions: Actions = {
	removeTranslation: removeTranslationAction(deleteCertificationTranslationOp),

	save: saveAction({
		steps: async (form, event) => {
			const id = event.params.id!;
			const changed = changedIn(form);
			const steps: SaveStep[] = [];

			if (changed(isMeta)) {
				const current = await getCertificationForAdmin(getDb(), id);
				steps.push({
					op: updateCertificationOp,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						slug: form.get('slug'),
						framework: form.get('framework'),
						issuer: textOrNull(form.get('issuer')),
						published: current?.published ?? false,
						certificateDocumentId: textOrNull(form.get('certificateDocumentId')),
						ownerStaffId: textOrNull(form.get('ownerStaffId')),
						reviewIntervalDays: numberOrNull(form.get('reviewIntervalDays')),
						validFrom: textOrNull(form.get('validFrom')),
						validUntil: textOrNull(form.get('validUntil'))
					})
				});
			}

			if (changed((name) => !isMeta(name))) {
				steps.push({
					op: setCertificationTranslations,
					input: (previous) => ({
						id,
						expectedUpdatedAt: versionAfter(previous, form),
						translations: translationsFromForm(form, getConfig().locales, ['scope'])
					})
				});
			}
			return steps;
		},
		onFailure: translationFailure,
		fallbackField: 'framework'
	}),

	setPublished: formAction(updateCertificationOp, {
		read: async (form, event) => {
			const current = await getCertificationForAdmin(getDb(), event.params.id!);
			if (!current) error(404, 'Certification not found');
			return {
				id: current.id,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				slug: current.slug,
				framework: current.framework,
				issuer: current.issuer,
				published: form.get('published') === 'true',
				certificateDocumentId: current.certificateDocumentId,
				ownerStaffId: current.ownerStaffId,
				reviewIntervalDays: current.reviewIntervalDays,
				validFrom: utcDay(current.validFrom),
				validUntil: utcDay(current.validUntil)
			};
		},
		fallbackField: 'published'
	}),

	markReviewed: formAction(markCertificationReviewed, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt')
		}),
		fallbackField: 'reviewed'
	}),

	remove: formAction(deleteCertificationOp, {
		read: (_form, event) => ({ id: event.params.id }),
		...landOn('/admin/certifications'),
		fallbackField: 'slug'
	})
};
