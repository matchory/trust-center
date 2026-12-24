import { sql } from 'drizzle-orm';
import { recordEvent, type StaffAct } from '../audit';
import {
	acceptanceDueDaysSetting,
	acceptanceScopeSetting,
	defaultTemplateSetting,
	type AcceptanceScope
} from '../nda/settings';
import { readSettings } from '../settings';
import { grantDefaultDaysSetting } from './grants';
import {
	refusesPersonalEmailSetting,
	responseTimeSetting,
	showsRestrictedAnswersSetting,
	type ResponseTimeDays
} from './portal-settings';
import type { Db } from '../db';

export interface AccessSettings {
	grantDefaultDays: number;
	defaultTemplateId: string | null;
	acceptanceScope: AcceptanceScope;
	acceptanceDueDays: number;
	responseTimeDays: ResponseTimeDays | null;
	refusesPersonalEmail: boolean;
	showsRestrictedAnswers: boolean;
}

export async function getAccessSettings(db: Db): Promise<AccessSettings> {
	const [
		grantDefaultDays,
		defaultTemplateId,
		acceptanceScope,
		acceptanceDueDays,
		responseTimeDays,
		refusesPersonalEmail,
		showsRestrictedAnswers
	] = await readSettings(db, [
		grantDefaultDaysSetting,
		defaultTemplateSetting,
		acceptanceScopeSetting,
		acceptanceDueDaysSetting,
		responseTimeSetting,
		refusesPersonalEmailSetting,
		showsRestrictedAnswersSetting
	]);

	return {
		grantDefaultDays,
		defaultTemplateId,
		acceptanceScope,
		acceptanceDueDays,
		responseTimeDays,
		refusesPersonalEmail,
		showsRestrictedAnswers
	};
}

export async function saveAccessSettings(
	db: Db,
	input: AccessSettings,
	by: StaffAct
): Promise<void> {
	await db.transaction(async (tx) => {
		// Two saves must not both read the old value and record the same move twice.
		await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('settings.access'))`);
		const [previousResponseTime, previousPersonalEmail, previousRestrictedAnswers] =
			await readSettings(tx, [
				responseTimeSetting,
				refusesPersonalEmailSetting,
				showsRestrictedAnswersSetting
			]);

		await grantDefaultDaysSetting.set(tx, input.grantDefaultDays);
		await defaultTemplateSetting.set(tx, input.defaultTemplateId);
		await acceptanceScopeSetting.set(tx, input.acceptanceScope);
		await acceptanceDueDaysSetting.set(tx, input.acceptanceDueDays);

		const event = {
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'setting',
			subjectId: 'access',
			ip: by.ip,
			ua: by.ua
		} as const;

		await recordEvent(tx, {
			...event,
			action: 'settings.access.updated',
			meta: {
				grantDefaultDays: input.grantDefaultDays,
				defaultTemplateId: input.defaultTemplateId,
				acceptanceScope: input.acceptanceScope,
				acceptanceDueDays: input.acceptanceDueDays
			}
		});

		if (input.responseTimeDays !== previousResponseTime) {
			await responseTimeSetting.set(tx, input.responseTimeDays);
			await recordEvent(tx, {
				...event,
				action: 'settings.access.response_time_set',
				meta: { responseTimeDays: input.responseTimeDays }
			});
		}

		if (input.refusesPersonalEmail !== previousPersonalEmail) {
			await refusesPersonalEmailSetting.set(tx, input.refusesPersonalEmail);
			await recordEvent(tx, {
				...event,
				action: 'settings.access.personal_email_notice_set',
				meta: { refusesPersonalEmail: input.refusesPersonalEmail }
			});
		}

		if (input.showsRestrictedAnswers !== previousRestrictedAnswers) {
			await showsRestrictedAnswersSetting.set(tx, input.showsRestrictedAnswers);
			await recordEvent(tx, {
				...event,
				action: 'settings.access.restricted_answers_set',
				meta: { showsRestrictedAnswers: input.showsRestrictedAnswers }
			});
		}
	});
}
