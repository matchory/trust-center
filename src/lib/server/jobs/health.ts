import { eq, like } from 'drizzle-orm';
import { setting } from '../db/schema';
import type { Db } from '../db';

const PREFIX = 'job.failing.';

export interface FailingJob {
	name: string;
	since: Date;
}

/** In the database, as the console may run in another process than the jobs. */
export async function recordJobHealth(db: Db, name: string, ok: boolean): Promise<void> {
	const key = `${PREFIX}${name}`;
	if (ok) {
		await db.delete(setting).where(eq(setting.key, key));
		return;
	}
	await db
		.insert(setting)
		.values({ key, value: new Date().toISOString() })
		.onConflictDoNothing({ target: setting.key });
}

export async function failingJobs(db: Db): Promise<FailingJob[]> {
	const rows = await db
		.select({ key: setting.key, since: setting.value })
		.from(setting)
		.where(like(setting.key, `${PREFIX}%`))
		.orderBy(setting.key);
	return rows.map((row) => ({
		name: row.key.slice(PREFIX.length),
		since: new Date(String(row.since))
	}));
}
