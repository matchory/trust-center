import { countryOptions } from '#lib/countries.ts';
import { consoleDomain, logoStep } from '#lib/server/admin/subprocessor-form.ts';
import { getConfig } from '#lib/server/config/index.ts';
import {
	openCreated,
	saveAction,
	translationFailure,
	translationsFromForm,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import { createSubprocessorOp } from '#lib/server/ops/content/subprocessors.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = ({ locals }) => ({
	breadcrumb: m.admin_new_subprocessor_title(),
	countries: countryOptions(locals.locale)
});

export const actions: Actions = {
	default: saveAction({
		steps: async (form) => {
			const steps: SaveStep[] = [
				{
					op: createSubprocessorOp,
					input: () => ({
						name: form.get('name'),
						legalEntity: form.get('legalEntity'),
						country: form.get('country'),
						region: form.get('region'),
						domain: consoleDomain(form.get('domain')) ?? undefined,
						translations: translationsFromForm(
							form,
							[getConfig().defaultLocale],
							['purpose', 'dataCategories']
						)
					})
				}
			];
			const logo = await logoStep(form);
			if (logo) steps.push(logo);
			return steps;
		},
		onSuccess: ([first], event) => openCreated('/admin/subprocessors')(first, event),
		onFailure: translationFailure,
		fallbackField: 'name'
	})
};
