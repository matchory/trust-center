import { getConfig } from '#lib/server/config/index.ts';
import {
	formAction,
	openCreated,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import { createAgreement } from '#lib/server/ops/content/agreements.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = () => ({ breadcrumb: m.admin_new_agreement_title() });

export const actions: Actions = {
	default: formAction(createAgreement, {
		read: (form) => ({
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['name', 'description'])
		}),
		onSuccess: openCreated('/admin/agreements'),
		onFailure: translationFailure,
		fallbackField: 'name'
	})
};
