import { invalidFail } from '#lib/server/admin/actions.ts';
import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { createRule } from '#lib/server/access/rules.ts';
import { listLabels } from '#lib/server/access/labels.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffAct } from '#lib/server/http/client-ip.ts';
import { readRuleForm } from '../rule-form';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	return { labels: await listLabels(getDb()) };
};

export const actions: Actions = {
	default: async (event) => {
		const parsed = readRuleForm(await event.request.formData());
		if (!parsed.success) return invalidFail(parsed.error, 'pattern');

		await createRule(getDb(), parsed.data, staffAct(event));

		redirect(303, localizePath('/admin/rules', event.locals.locale));
	}
};
