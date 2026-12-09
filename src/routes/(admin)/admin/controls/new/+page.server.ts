import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { listControlGroups } from '#lib/server/content/controls.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction } from '#lib/server/ops/adapters/form.ts';
import { createControlOp } from '#lib/server/ops/content/controls.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ groups: await listControlGroups(getDb()) });

export const actions: Actions = {
	// `controls.create`: a taken slug is an operator typo answered on `slug`,
	// not a 500, and the new control starts unpublished.
	default: formAction(createControlOp, {
		read: (form) => ({
			slug: form.get('slug'),
			groupId: form.get('groupId'),
			status: form.get('status') ?? undefined
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/controls/${(result as { id: string }).id}`, event.locals.locale)
			),
		fallbackField: 'slug'
	})
};
