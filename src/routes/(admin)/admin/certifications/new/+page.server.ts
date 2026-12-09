import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { formAction } from '#lib/server/ops/adapters/form.ts';
import { createCertificationOp } from '#lib/server/ops/content/certifications.ts';
import type { Actions } from './$types';

export const actions: Actions = {
	default: formAction(createCertificationOp, {
		read: (form) => ({
			slug: form.get('slug'),
			framework: form.get('framework'),
			// The issuer is optional: an empty input is no auditor, not an empty name.
			issuer: String(form.get('issuer') ?? '').trim() || null
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/certifications/${(result as { id: string }).id}`, event.locals.locale)
			),
		fallbackField: 'slug'
	})
};
