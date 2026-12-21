import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import {
	formAction,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import { createCertificationOp } from '#lib/server/ops/content/certifications.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

// The page's own name: the top bar's last crumb and the tab's title. The
// <h1> says the same, and the section crumb before it names the parent.
export const load: PageServerLoad = () => ({ breadcrumb: m.admin_new_certification_title() });

export const actions: Actions = {
	// `certifications.create` from the framework, which the address is made
	// from, and the scope in the default locale. The new certification starts
	// unpublished; a blank scope is left out rather than refused.
	default: formAction(createCertificationOp, {
		read: (form) => ({
			framework: form.get('framework'),
			// The issuer is optional: an empty input is no auditor, not an empty name.
			issuer: String(form.get('issuer') ?? '').trim() || null,
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['scope'])
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/certifications/${(result as { id: string }).id}`, event.locals.locale)
			),
		onFailure: translationFailure,
		fallbackField: 'framework'
	})
};
