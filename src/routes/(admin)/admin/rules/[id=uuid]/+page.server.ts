import { error, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import {
	deleteRule,
	getRule,
	ruleFromForm,
	ruleSchema,
	updateRule
} from '#lib/server/access/rules.ts';
import { listLabels } from '#lib/server/access/labels.ts';
import { invalidFail } from '#lib/server/admin/actions.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffAct } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
	const db = getDb();
	const rule = await getRule(db, params.id);
	if (!rule) error(404, 'Rule not found');
	return { rule, breadcrumb: rule.pattern, labels: await listLabels(db) };
};

export const actions: Actions = {
	saveMeta: async (event) => {
		const parsed = ruleSchema.safeParse(ruleFromForm(await readForm(event.request)));
		if (!parsed.success) return invalidFail(parsed.error, 'pattern');

		if (!(await updateRule(getDb(), event.params.id, parsed.data, staffAct(event)))) {
			error(404, 'Rule not found');
		}
		return { saved: true };
	},

	remove: async (event) => {
		if (!(await deleteRule(getDb(), event.params.id, staffAct(event)))) {
			error(404, 'Rule not found');
		}
		redirect(303, localizePath('/admin/rules', event.locals.locale));
	}
};
