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
}

/** What the access settings page shows, in one round trip. */
export async function getAccessSettings(db: Db): Promise<AccessSettings> {
	const [
		grantDefaultDays,
		defaultTemplateId,
		acceptanceScope,
		acceptanceDueDays,
		responseTimeDays,
		refusesPersonalEmail
	] = await readSettings(db, [
		grantDefaultDaysSetting,
		defaultTemplateSetting,
		acceptanceScopeSetting,
		acceptanceDueDaysSetting,
		responseTimeSetting,
		refusesPersonalEmailSetting
	]);

	return {
		grantDefaultDays,
		defaultTemplateId,
		acceptanceScope,
		acceptanceDueDays,
		responseTimeDays,
		refusesPersonalEmail
	};
}

/**
 * The access settings page's save: every setting and its events, in one
 * transaction, so the log cannot say a value was set that a failed save left
 * unwritten.
 */
export async function saveAccessSettings(
	db: Db,
	input: AccessSettings,
	by: StaffAct
): Promise<void> {
	await db.transaction(async (tx) => {
		// Whether a setting moved decides whether it is recorded, so two saves
		// must not both read the old value: the second waits for the first.
		await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('settings.access'))`);
		const [previousResponseTime, previousPersonalEmail] = await readSettings(tx, [
			responseTimeSetting,
			refusesPersonalEmailSetting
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

		// The values themselves, unlike branding's field-names-only rule: this is
		// operator configuration, and "what did this deployment require, and for
		// how long" is a question the log should be able to answer.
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

		// One event per setting and only when it moved, so the log answers "when
		// did the stated response time change" without a row per unrelated save.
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
	});
}
