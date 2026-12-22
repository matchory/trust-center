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
import { duplicateFail, invalidFail } from '#lib/server/admin/actions.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { ruleAuditMeta } from '../audit-meta';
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

		let found: boolean;
		try {
			found = await getDb().transaction(async (tx) => {
				if (!(await updateRule(tx, event.params.id, parsed.data))) return false;
				await recordEvent(tx, {
					action: 'access_rule.updated',
					actor: { type: 'staff', id: event.locals.staff!.id },
					subjectType: 'access_rule',
					subjectId: event.params.id,
					ip: clientIp(event) ?? undefined,
					meta: ruleAuditMeta(parsed.data)
				});
				return true;
			});
		} catch (cause) {
			return duplicateFail(cause, 'pattern');
		}
		if (!found) error(404, 'Rule not found');

		return { saved: true };
	},

	remove: async (event) => {
		const db = getDb();
		const deleted = await db.transaction(async (tx) => {
			const rule = await getRule(tx, event.params.id);
			if (!rule || !(await deleteRule(tx, event.params.id))) return false;

			await recordEvent(tx, {
				action: 'access_rule.deleted',
				actor: { type: 'staff', id: event.locals.staff!.id },
				subjectType: 'access_rule',
				subjectId: event.params.id,
				ip: clientIp(event) ?? undefined,
				meta: ruleAuditMeta(rule)
			});
			return true;
		});
		if (!deleted) error(404, 'Rule not found');

		redirect(303, localizePath('/admin/rules', event.locals.locale));
	}
};
