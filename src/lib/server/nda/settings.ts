import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { setting } from '../db/schema';
import type { Db } from '../db';
import { ACCEPTANCE_SCOPES } from '../../nda-types';
import type { AcceptanceScope } from '../../nda-types';

export { ACCEPTANCE_SCOPES };
export type { AcceptanceScope };

export const DEFAULT_TEMPLATE_SETTING_KEY = 'nda.default_template_id';
export const ACCEPTANCE_SCOPE_SETTING_KEY = 'nda.acceptance_scope';
export const ACCEPTANCE_DUE_DAYS_SETTING_KEY = 'nda.acceptance_due_days';

const templateIdSchema = z.string().uuid().nullable();
const acceptanceScopeSchema = z.enum(ACCEPTANCE_SCOPES);
const acceptanceDueDaysSchema = z.number().int().positive().max(3650);

export async function defaultTemplateId(db: Db): Promise<string | null> {
	const [row] = await db
		.select()
		.from(setting)
		.where(eq(setting.key, DEFAULT_TEMPLATE_SETTING_KEY))
		.limit(1);

	const parsed = templateIdSchema.safeParse(row?.value);
	return parsed.success ? parsed.data : null;
}

/** `null` deletes the row: drizzle maps it to SQL NULL, which `setting.value` refuses. */
export async function setDefaultTemplateId(db: Db, id: string | null): Promise<void> {
	const value = templateIdSchema.parse(id);

	if (value === null) {
		await db.delete(setting).where(eq(setting.key, DEFAULT_TEMPLATE_SETTING_KEY));
		return;
	}

	await db
		.insert(setting)
		.values({ key: DEFAULT_TEMPLATE_SETTING_KEY, value })
		.onConflictDoUpdate({
			target: setting.key,
			set: { value, updatedAt: new Date() }
		});
}

export async function acceptanceScope(db: Db): Promise<AcceptanceScope> {
	const [row] = await db
		.select()
		.from(setting)
		.where(eq(setting.key, ACCEPTANCE_SCOPE_SETTING_KEY))
		.limit(1);

	const parsed = acceptanceScopeSchema.safeParse(row?.value);
	return parsed.success ? parsed.data : 'person';
}

export async function setAcceptanceScope(db: Db, scope: AcceptanceScope): Promise<void> {
	const value = acceptanceScopeSchema.parse(scope);
	await db
		.insert(setting)
		.values({ key: ACCEPTANCE_SCOPE_SETTING_KEY, value })
		.onConflictDoUpdate({
			target: setting.key,
			set: { value, updatedAt: new Date() }
		});
}

export async function acceptanceDueDays(db: Db, fallback: number): Promise<number> {
	const [row] = await db
		.select()
		.from(setting)
		.where(eq(setting.key, ACCEPTANCE_DUE_DAYS_SETTING_KEY))
		.limit(1);

	const parsed = acceptanceDueDaysSchema.safeParse(row?.value);
	return parsed.success ? parsed.data : fallback;
}

export async function setAcceptanceDueDays(db: Db, days: number): Promise<void> {
	const value = acceptanceDueDaysSchema.parse(days);
	await db
		.insert(setting)
		.values({ key: ACCEPTANCE_DUE_DAYS_SETTING_KEY, value })
		.onConflictDoUpdate({
			target: setting.key,
			set: { value, updatedAt: new Date() }
		});
}
