import { getConfig } from '#lib/server/config/index.ts';
import {
	formAction,
	openCreated,
	textOrNull,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import { createCertificationOp } from '#lib/server/ops/content/certifications.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = () => ({ breadcrumb: m.admin_new_certification_title() });

export const actions: Actions = {
	default: formAction(createCertificationOp, {
		read: (form) => ({
			framework: form.get('framework'),
			issuer: textOrNull(form.get('issuer')),
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['scope'])
		}),
		onSuccess: openCreated('/admin/certifications'),
		onFailure: translationFailure,
		fallbackField: 'framework'
	})
};
