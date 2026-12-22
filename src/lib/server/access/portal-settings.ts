import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { setting } from '../db/schema';

export const RESPONSE_TIME_DAYS = [1, 2, 3, 5] as const;
export type ResponseTimeDays = (typeof RESPONSE_TIME_DAYS)[number];

export const RESPONSE_TIME_SETTING_KEY = 'access.response_time_days';
export const REFUSES_PERSONAL_EMAIL_SETTING_KEY = 'access.refuses_personal_email';

export const responseTimeSchema = z.literal(RESPONSE_TIME_DAYS);

async function read(db: Db, key: string): Promise<unknown> {
	const [row] = await db.select().from(setting).where(eq(setting.key, key)).limit(1);
	return row?.value;
}

async function write(db: Db, key: string, value: unknown): Promise<void> {
	await db
		.insert(setting)
		.values({ key, value })
		.onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
}

export async function responseTimeDays(db: Db): Promise<ResponseTimeDays | null> {
	const parsed = responseTimeSchema.safeParse(await read(db, RESPONSE_TIME_SETTING_KEY));
	return parsed.success ? parsed.data : null;
}

export async function setResponseTimeDays(db: Db, value: ResponseTimeDays | null): Promise<void> {
	if (value === null) {
		await db.delete(setting).where(eq(setting.key, RESPONSE_TIME_SETTING_KEY));
		return;
	}
	await write(db, RESPONSE_TIME_SETTING_KEY, responseTimeSchema.parse(value));
}

export async function refusesPersonalEmail(db: Db): Promise<boolean> {
	const parsed = z.boolean().safeParse(await read(db, REFUSES_PERSONAL_EMAIL_SETTING_KEY));
	return parsed.success ? parsed.data : false;
}

export async function setRefusesPersonalEmail(db: Db, value: boolean): Promise<void> {
	await write(db, REFUSES_PERSONAL_EMAIL_SETTING_KEY, z.boolean().parse(value));
}
