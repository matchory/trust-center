import { getConfig } from '#lib/server/config/index.ts';
import {
	formAction,
	openCreated,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import { createPostureOp } from '#lib/server/ops/content/posture.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = () => ({ breadcrumb: m.admin_new_posture_title() });

export const actions: Actions = {
	default: formAction(createPostureOp, {
		read: (form) => ({
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['label', 'statement'])
		}),
		onSuccess: openCreated('/admin/posture'),
		onFailure: translationFailure,
		fallbackField: 'label'
	})
};
