import { invalidFail } from '#lib/server/admin/actions.ts';
import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { createRule, ruleSchema } from '#lib/server/access/rules.ts';
import { listLabels } from '#lib/server/access/labels.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { ruleAuditMeta } from '../audit-meta';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = async () => {
	return { labels: await listLabels(getDb()), breadcrumb: m.admin_new_rule_title() };
};

export const actions: Actions = {
	default: async (event) => {
		const form = await readForm(event.request);
		const parsed = ruleSchema.safeParse({
			pattern: form.get('pattern'),
			action: form.get('action'),
			tiers: form.getAll('tiers').map(String),
			priority: form.get('priority') ?? 100,
			requiredLabelId: form.get('requiredLabelId') ?? '',
			note: form.get('note') ?? ''
		});

		if (!parsed.success) return invalidFail(parsed.error, 'pattern');

		const db = getDb();
		await db.transaction(async (tx) => {
			const id = await createRule(tx, parsed.data);

			await recordEvent(tx, {
				action: 'access_rule.created',
				actor: { type: 'staff', id: event.locals.staff!.id },
				subjectType: 'access_rule',
				subjectId: id,
				ip: clientIp(event) ?? undefined,
				meta: ruleAuditMeta(parsed.data)
			});
		});

		redirect(303, localizePath('/admin/rules', event.locals.locale));
	}
};
