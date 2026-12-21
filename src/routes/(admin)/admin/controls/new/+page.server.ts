import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { listControlGroups } from '#lib/server/content/controls.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { getConfig } from '#lib/server/config/index.ts';
import {
	formAction,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import { createControlOp } from '#lib/server/ops/content/controls.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

// The page's own name: the top bar's last crumb and the tab's title. The
// <h1> says the same, and the section crumb before it names the parent.
export const load: PageServerLoad = async () => ({
	groups: await listControlGroups(getDb()),
	breadcrumb: m.admin_new_control_title()
});

export const actions: Actions = {
	// `controls.create` from the title a visitor will read, in the default
	// locale: the slug is made from it, so nobody has to invent an address to
	// make a control. The new control starts unpublished.
	default: formAction(createControlOp, {
		read: (form) => ({
			translations: translationsFromForm(
				form,
				[getConfig().defaultLocale],
				['title', 'description']
			),
			groupId: form.get('groupId'),
			status: form.get('status') ?? undefined
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/controls/${(result as { id: string }).id}`, event.locals.locale)
			),
		onFailure: translationFailure,
		fallbackField: 'title'
	})
};
