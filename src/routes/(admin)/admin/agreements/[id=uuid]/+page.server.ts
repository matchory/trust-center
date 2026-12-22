import { error, redirect } from '@sveltejs/kit';
import { nameOf } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { queryEvents } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { getTemplate } from '#lib/server/nda/templates.ts';
import {
	formAction,
	saveAction,
	translationFailure,
	translationsFromForm,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import {
	createAgreementVersion,
	setAgreementTranslations,
	updateAgreement
} from '#lib/server/ops/content/agreements.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const [template, events] = await Promise.all([
		getTemplate(db, params.id, getConfig().locales),
		queryEvents(db, { subjectType: 'nda_template', subjectId: params.id, limit: 5 })
	]);
	if (!template) error(404, 'Agreement not found');
	return {
		template,
		breadcrumb: nameOf(template.names, locals.locale, getConfig().defaultLocale) ?? template.slug,
		locales: getConfig().locales,
		// Projected by `auditHistory`, so no `ip` or `ua` reaches the browser.
		history: await auditHistory(db, events)
	};
};

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs.
export const actions: Actions = {
	// The editor's one save (spec "One save, many operations"): the identifier
	// and the names, each only if the save bar says it changed, in one
	// transaction. Without JavaScript the bar sends no `_changed`, and both run.
	// A version's text is saved on the version's own page, and nothing here
	// publishes (spec "What the save bar does not cover").
	save: saveAction({
		steps: (form, event) => {
			const id = event.params.id!;
			const changed = form.getAll('_changed').map(String);
			const all = changed.length === 0;
			const steps: SaveStep[] = [];

			if (all || changed.includes('slug')) {
				steps.push({
					op: updateAgreement,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						slug: form.get('slug')
					})
				});
			}

			if (all || changed.some((name) => name !== 'slug')) {
				steps.push({
					op: setAgreementTranslations,
					// A first step moved the version, so this one expects the new one.
					input: (previous) => ({
						id,
						expectedUpdatedAt:
							(previous as { updatedAt: string } | null)?.updatedAt ??
							form.get('expectedUpdatedAt'),
						translations: translationsFromForm(form, getConfig().locales, ['name', 'description'])
					})
				});
			}
			return steps;
		},
		onFailure: translationFailure,
		fallbackField: 'name'
	}),

	// A new draft opens where its text is written. Its own action in the rail,
	// never part of the save (spec "Agreement versions"). It starts from the
	// text of the version the form names (the one in force, or the version
	// page's own), or empty when it names none.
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
