import { staleVersionFail, type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { RESPONSE_TIME_DAYS, responseTimeSchema } from '#lib/server/access/portal-settings.ts';
import {
	accessSettingsVersion,
	getAccessSettings,
	saveAccessSettings
} from '#lib/server/access/settings.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffAct } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import { ACCEPTANCE_SCOPES } from '#lib/server/nda/settings.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const config = getConfig();
	const db = getDb();

	const [settings, templates] = await Promise.all([
		getAccessSettings(db),
		listTemplates(db, config.locales)
	]);

	return {
		...settings,
		version: accessSettingsVersion(settings),
		envDefault: config.accessGrantDefaultDays,
		acceptanceDueDaysEnvDefault: config.ndaAcceptanceDueDays,
		templates,
		responseTimeChoices: RESPONSE_TIME_DAYS
	};
};

const days = z.coerce.number().int().positive().max(3650);
const templateIdField = z.preprocess(
	(value) => (value === '' ? null : value),
	z.string().uuid().nullable()
);
const scopeField = z.enum(ACCEPTANCE_SCOPES);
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

		const outcome = await saveAccessSettings(
			getDb(),
			String(form.get('expectedVersion') ?? ''),
			{
				grantDefaultDays: grantDefaultDays.data,
				defaultTemplateId: parsedTemplateId.data,
				acceptanceScope: parsedScope.data,
				acceptanceDueDays: parsedDueDays.data,
				responseTimeDays: parsedResponseTime.data,
				refusesPersonalEmail: form.has('refusesPersonalEmail'),
				showsRestrictedAnswers: form.has('showsRestrictedAnswers')
			},
			staffAct(event)
		);

		if (outcome === 'stale') return staleVersionFail();
		return { saved: true };
	}
};
