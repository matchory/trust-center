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
import { invalidFail, staleVersionFail } from '#lib/server/admin/actions.ts';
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

const versionIn = (form: FormData) => String(form.get('expectedVersion') ?? '');

export const actions: Actions = {
	saveMeta: async (event) => {
		const form = await readForm(event.request);
		const parsed = ruleSchema.safeParse(ruleFromForm(form));
		if (!parsed.success) return invalidFail(parsed.error, 'pattern');

		const { id } = event.params;
		const outcome = await updateRule(getDb(), id, versionIn(form), parsed.data, staffAct(event));
		if (outcome === 'missing') error(404, 'Rule not found');
		if (outcome === 'stale') return staleVersionFail();
		return { saved: true };
	},

	remove: async (event) => {
		const version = versionIn(await readForm(event.request));
		const outcome = await deleteRule(getDb(), event.params.id, version, staffAct(event));
		if (outcome === 'missing') error(404, 'Rule not found');
		if (outcome === 'stale') return staleVersionFail();
		redirect(303, localizePath('/admin/rules', event.locals.locale));
	}
};
