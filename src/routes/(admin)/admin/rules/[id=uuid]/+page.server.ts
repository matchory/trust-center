import { error, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import {
	deleteRule,
	getRule,
	postedTiers,
	ruleSchema,
	updateRule
} from '#lib/server/access/rules.ts';
import { listLabels } from '#lib/server/access/labels.ts';
import { saveMetaAction } from '#lib/server/admin/actions.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { ruleAuditMeta } from '../audit-meta';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
	const db = getDb();
	const rule = await getRule(db, params.id);
	if (!rule) error(404, 'Rule not found');
	return { rule, breadcrumb: rule.pattern, labels: await listLabels(db) };
};

export const actions: Actions = {
	// `access_rule` has no translations and no published state, so this is
	// `saveMetaAction` at its plainest: parse, update, record
	// `access_rule.updated` with the rule in `meta` — everything but the note
	// body, for the reason `ruleAuditMeta` records. The explicit `meta` is what
	// keeps a field added to `ruleSchema` out of a published column by default.
	saveMeta: saveMetaAction({
		type: 'access_rule',
		schema: ruleSchema,
		read: (form) => ({
			pattern: form.get('pattern'),
			action: form.get('action'),
			tiers: postedTiers(form.get('action'), form.getAll('tiers').map(String)),
			priority: form.get('priority') ?? 100,
			requiredLabelId: form.get('requiredLabelId') ?? '',
			note: form.get('note') ?? ''
		}),
		update: (db, id, data) => updateRule(db, id, data),
		meta: ruleAuditMeta,
		fallbackField: 'pattern'
	}),

	remove: async (event) => {
		const db = getDb();
		const deleted = await db.transaction(async (tx) => {
			// Read before the delete: the audit row is the only place a deleted rule
			// survives, and "what did that rule say" is the question asked afterwards.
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
