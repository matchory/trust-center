import { eq } from 'drizzle-orm';
import { setting } from '../db/schema';
import { CANARY_SETTING_KEY, canaryValue } from './secret';
import type { Db } from '../db';

/** Detects a changed EVENT_SIGNING_KEY, which would otherwise silently re-key every endpoint. */
export async function checkSigningKeyCanary(
	db: Db,
	signingKey: string | undefined
): Promise<'ok' | 'mismatch' | 'absent'> {
	if (signingKey === undefined) return 'absent';

	const expected = canaryValue(signingKey);
	const [row] = await db
		.select({ value: setting.value })
		.from(setting)
		.where(eq(setting.key, CANARY_SETTING_KEY))
		.limit(1);

	if (!row) {
		await db.insert(setting).values({ key: CANARY_SETTING_KEY, value: expected });
		return 'ok';
	}

	return row.value === expected ? 'ok' : 'mismatch';
}
