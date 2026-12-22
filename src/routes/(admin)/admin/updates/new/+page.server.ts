import { getConfig } from '#lib/server/config/index.ts';
import {
	formAction,
	openCreated,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import { createUpdateOp } from '#lib/server/ops/content/updates.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = () => ({ breadcrumb: m.admin_new_update_title() });

export const actions: Actions = {
	default: formAction(createUpdateOp, {
		read: (form) => ({
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['title', 'body']),
			kind: form.get('kind') ?? 'advisory'
		}),
		onSuccess: openCreated('/admin/updates'),
		onFailure: translationFailure,
		fallbackField: 'title'
	})
};
