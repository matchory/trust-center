import { redirect } from '@sveltejs/kit';
import { countryOptions } from '#lib/countries.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { consoleDomain, logoStep } from '#lib/server/admin/subprocessor-form.ts';
import { getConfig } from '#lib/server/config/index.ts';
import {
	saveAction,
	translationFailure,
	translationsFromForm,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import { createSubprocessorOp } from '#lib/server/ops/content/subprocessors.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

// The page's own name: the top bar's last crumb and the tab's title. The
// <h1> says the same, and the section crumb before it names the parent.
export const load: PageServerLoad = ({ locals }) => ({
	breadcrumb: m.admin_new_subprocessor_title(),
	countries: countryOptions(locals.locale)
});

/** The new row's id and version, which the logo's step writes against. */
const created = (previous: unknown) => previous as { id: string; updatedAt: string };

export const actions: Actions = {
	// `subprocessors.create` from the name, which the address is made from, the
	// texts in the default locale, and the logo the field staged, in one
	// transaction: a logo refused leaves no subprocessor behind. It starts
	// unpublished; blank texts are left out rather than refused.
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
			const logo = await logoStep(
				form,
				(previous) => created(previous).id,
				(previous) => created(previous).updatedAt
			);
			if (logo) steps.push(logo);
			return steps;
		},
		onSuccess: (results, event) =>
			redirect(
				303,
				localizePath(`/admin/subprocessors/${created(results[0]).id}`, event.locals.locale)
			),
		onFailure: translationFailure,
		fallbackField: 'name'
	})
};
