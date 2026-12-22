import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { formAction } from '#lib/server/ops/adapters/form.ts';
import { createCertificationOp } from '#lib/server/ops/content/certifications.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = () => ({ breadcrumb: m.admin_new_certification_title() });

export const actions: Actions = {
	default: formAction(createCertificationOp, {
		read: (form) => ({
			framework: form.get('framework'),
			issuer: String(form.get('issuer') ?? '').trim() || null
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/certifications/${(result as { id: string }).id}`, event.locals.locale)
			),
		fallbackField: 'framework'
	})
};
