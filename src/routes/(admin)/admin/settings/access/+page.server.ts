import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { defaultGrantDays, setDefaultGrantDays } from '#lib/server/access/grants.ts';
import {
	refusesPersonalEmail,
	RESPONSE_TIME_DAYS,
	responseTimeDays,
	responseTimeSchema,
	setRefusesPersonalEmail,
	setResponseTimeDays
} from '#lib/server/access/portal-settings.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import {
	ACCEPTANCE_SCOPES,
	acceptanceDueDays,
	acceptanceScope,
	defaultTemplateId,
	setAcceptanceDueDays,
	setAcceptanceScope,
	setDefaultTemplateId
} from '#lib/server/nda/settings.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const config = getConfig();
	const db = getDb();

	const [grantDefaultDays, template, scope, dueDays, templates, responseTime, refusesPersonal] =
		await Promise.all([
			defaultGrantDays(db, config.accessGrantDefaultDays),
			defaultTemplateId(db),
			acceptanceScope(db),
			acceptanceDueDays(db, config.ndaAcceptanceDueDays),
			listTemplates(db, config.locales),
			responseTimeDays(db),
			refusesPersonalEmail(db)
		]);

	return {
		grantDefaultDays,
		envDefault: config.accessGrantDefaultDays,
		defaultTemplateId: template,
		acceptanceScope: scope,
		acceptanceDueDays: dueDays,
		acceptanceDueDaysEnvDefault: config.ndaAcceptanceDueDays,
		templates,
		responseTimeDays: responseTime,
		refusesPersonalEmail: refusesPersonal,
		responseTimeChoices: RESPONSE_TIME_DAYS
	};
};

const days = z.coerce.number().int().positive().max(3650);
const templateIdField = z.preprocess(
	(value) => (value === '' ? null : value),
	z.string().uuid().nullable()
);
const scopeField = z.enum(ACCEPTANCE_SCOPES);
// An empty choice is "no stated time", which is a value and not a missing field.
const responseTimeField = z.preprocess(
	(value) => (value === '' ? null : value),
	z.coerce.number().pipe(responseTimeSchema).nullable()
);

export const actions: Actions = {
	default: async (event) => {
		const form = await readForm(event.request);

		const grantDefaultDays = days.safeParse(form.get('grantDefaultDays'));
		if (!grantDefaultDays.success)
			return fail<AdminActionFailure>(400, { field: 'grantDefaultDays' });

		const parsedTemplateId = templateIdField.safeParse(form.get('defaultTemplateId'));
		if (!parsedTemplateId.success)
			return fail<AdminActionFailure>(400, { field: 'defaultTemplateId' });

		const parsedScope = scopeField.safeParse(form.get('acceptanceScope'));
		if (!parsedScope.success) return fail<AdminActionFailure>(400, { field: 'acceptanceScope' });

		const parsedDueDays = days.safeParse(form.get('acceptanceDueDays'));
		if (!parsedDueDays.success)
			return fail<AdminActionFailure>(400, { field: 'acceptanceDueDays' });

		const parsedResponseTime = responseTimeField.safeParse(form.get('responseTimeDays'));
		if (!parsedResponseTime.success)
			return fail<AdminActionFailure>(400, { field: 'responseTimeDays' });

		// A checkbox posts nothing when it is clear, so absence is the value.
		const personalEmail = form.has('refusesPersonalEmail');

		const db = getDb();
		// Every setting and its event in one transaction: a save that failed half
		// way would leave access deciding by a rule nobody is on record as setting.
		await db.transaction(async (tx) => {
			const [previousResponseTime, previousPersonalEmail] = await Promise.all([
				responseTimeDays(tx),
				refusesPersonalEmail(tx)
			]);

			await setDefaultGrantDays(tx, grantDefaultDays.data);
			await setDefaultTemplateId(tx, parsedTemplateId.data);
			await setAcceptanceScope(tx, parsedScope.data);
			await setAcceptanceDueDays(tx, parsedDueDays.data);

			// The values themselves, unlike branding's field-names-only rule: this is
			// operator configuration, and "what did this deployment require, and for
			// how long" is a question the log should be able to answer.
			await recordEvent(tx, {
				action: 'settings.access.updated',
				actor: { type: 'staff', id: event.locals.staff!.id },
				subjectType: 'setting',
				subjectId: 'access',
				ip: clientIp(event) ?? undefined,
				meta: {
					grantDefaultDays: grantDefaultDays.data,
					defaultTemplateId: parsedTemplateId.data,
					acceptanceScope: parsedScope.data,
					acceptanceDueDays: parsedDueDays.data
				}
			});

			// One event per setting and only when it moved, so the log answers "when
			// did the stated response time change" without a row per unrelated save.
			const actor = { type: 'staff', id: event.locals.staff!.id } as const;

			if (parsedResponseTime.data !== previousResponseTime) {
				await setResponseTimeDays(tx, parsedResponseTime.data);
				await recordEvent(tx, {
					action: 'settings.access.response_time_set',
					actor,
					subjectType: 'setting',
					subjectId: 'access',
					ip: clientIp(event) ?? undefined,
					meta: { responseTimeDays: parsedResponseTime.data }
				});
			}

			if (personalEmail !== previousPersonalEmail) {
				await setRefusesPersonalEmail(tx, personalEmail);
				await recordEvent(tx, {
					action: 'settings.access.personal_email_notice_set',
					actor,
					subjectType: 'setting',
					subjectId: 'access',
					ip: clientIp(event) ?? undefined,
					meta: { refusesPersonalEmail: personalEmail }
				});
			}
		});

		return { saved: true };
	}
};
