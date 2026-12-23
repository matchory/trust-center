import { invalidFail } from '#lib/server/admin/actions.ts';
import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { createRule, ruleFromForm, ruleSchema } from '#lib/server/access/rules.ts';
import { listLabels } from '#lib/server/access/labels.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffAct } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = async () => {
	return { labels: await listLabels(getDb()), breadcrumb: m.admin_new_rule_title() };
};

export const actions: Actions = {
	default: async (event) => {
		const parsed = ruleSchema.safeParse(ruleFromForm(await readForm(event.request)));
		if (!parsed.success) return invalidFail(parsed.error, 'pattern');

		await createRule(getDb(), parsed.data, staffAct(event));

		redirect(303, localizePath('/admin/rules', event.locals.locale));
	}
};
