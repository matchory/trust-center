import { error } from '@sveltejs/kit';
import { nameOf } from '#lib/admin/names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { getTemplate } from '#lib/server/nda/templates.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	createAgreementVersion,
	setAgreementTranslations,
	updateAgreement
} from '#lib/server/ops/content/agreements.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const template = await getTemplate(getDb(), params.id, getConfig().locales);
	if (!template) error(404, 'Agreement not found');
	return {
		template,
		breadcrumb: nameOf(template.names, locals.locale, getConfig().defaultLocale) ?? template.slug,
		locales: getConfig().locales
	};
};

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs.
export const actions: Actions = {
	saveMeta: formAction(updateAgreement, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			slug: form.get('slug')
		}),
		fallbackField: 'slug'
	}),

	saveTranslations: formAction(setAgreementTranslations, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: translationsFromForm(form, getConfig().locales, ['name', 'description'])
		}),
		fallbackField: 'name'
	}),

	createVersion: formAction(createAgreementVersion, {
		read: (_form, event) => ({ templateId: event.params.id }),
		fallbackField: 'templateId'
	})
};
