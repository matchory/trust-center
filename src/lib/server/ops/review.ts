import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { setting } from '../db/schema';

/** Stored as names, so they are permanent once written. */
export const REVIEW_TYPES = [
	'answers',
	'controls',
	'certifications',
	'subprocessors',
	'posture',
	'documents',
	'updates',
	'agreements'
] as const;
export type ReviewType = (typeof REVIEW_TYPES)[number];

export const REVIEW_SETTING_KEY = 'agents.review';

const stored = z.array(z.enum(REVIEW_TYPES));

/**
 * Read per call, never cached, so every replica acts on a change at once. A
 * malformed row reads as none rather than failing every agent call.
 */
export async function reviewedTypes(db: Db): Promise<ReviewType[]> {
	const [row] = await db
		.select({ value: setting.value })
		.from(setting)
		.where(eq(setting.key, REVIEW_SETTING_KEY));
	const parsed = stored.safeParse(row?.value ?? []);
	return parsed.success ? parsed.data : [];
}

export async function setReviewedTypes(db: Db, types: readonly ReviewType[]): Promise<void> {
	const value = REVIEW_TYPES.filter((type) => types.includes(type));
	await db
		.insert(setting)
		.values({ key: REVIEW_SETTING_KEY, value })
		.onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
}
