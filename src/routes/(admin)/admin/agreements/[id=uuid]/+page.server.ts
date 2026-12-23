import { error, redirect } from '@sveltejs/kit';
import { nameOf } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { subjectHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { getTemplate } from '#lib/server/nda/templates.ts';
import {
	changedIn,
	formAction,
	removeTranslationAction,
	saveAction,
	translationFailure,
	translationsFromForm,
	versionAfter,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import {
	createAgreementVersion,
	deleteAgreementTranslationOp,
	setAgreementTranslations,
	updateAgreement
} from '#lib/server/ops/content/agreements.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const [template, history] = await Promise.all([
		getTemplate(db, params.id, getConfig().locales),
		subjectHistory(db, 'nda_template', params.id)
	]);
	if (!template) error(404, 'Agreement not found');
	return {
		template,
		breadcrumb: nameOf(template.names, locals.locale, getConfig().defaultLocale) ?? template.slug,
		locales: getConfig().locales,
		history
	};
};

export const actions: Actions = {
	removeTranslation: removeTranslationAction(deleteAgreementTranslationOp),

	save: saveAction({
		steps: (form, event) => {
			const id = event.params.id!;
			const changed = changedIn(form);
			const steps: SaveStep[] = [];

			if (changed((name) => name === 'slug')) {
				steps.push({
					op: updateAgreement,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						slug: form.get('slug')
					})
				});
			}

			if (changed((name) => name !== 'slug')) {
				steps.push({
					op: setAgreementTranslations,
					input: (previous) => ({
						id,
						expectedUpdatedAt: versionAfter(previous, form),
						translations: translationsFromForm(form, getConfig().locales, ['name', 'description'])
					})
				});
			}
			return steps;
		},
		onFailure: translationFailure,
		fallbackField: 'name'
	}),

	createVersion: formAction(createAgreementVersion, {
		read: (form, event) => ({
			templateId: event.params.id,
			copyFrom: String(form.get('copyFrom') ?? '') || undefined
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(
					`/admin/agreements/${event.params.id}/versions/${(result as { versionId: string }).versionId}`,
					event.locals.locale
				)
			),
		fallbackField: 'templateId'
	})
};
