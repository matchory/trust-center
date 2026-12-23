import { eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import { setting } from './db/schema';
import type { Db } from './db';

/** A stored value that fails validation reads as the fallback: it must not take a page down. */
export interface Setting<T> {
	readonly key: string;
	read(stored: unknown): T;
	get(db: Db): Promise<T>;
	/** `null` deletes the row: drizzle maps it to SQL NULL, which `setting.value` refuses. */
	set(db: Db, value: T): Promise<void>;
}

/** A fallback from the environment is a function, so importing the module reads no config. */
export function defineSetting<T>(
	key: string,
	schema: z.ZodType<T>,
	fallback: T | (() => T)
): Setting<T> {
	const read = (stored: unknown): T => {
		const parsed = schema.safeParse(stored);
		if (parsed.success) return parsed.data;
		return typeof fallback === 'function' ? (fallback as () => T)() : fallback;
	};

	return {
		key,
		read,
		async get(db) {
			const [row] = await db
				.select({ value: setting.value })
				.from(setting)
				.where(eq(setting.key, key))
				.limit(1);
			return read(row?.value);
		},
		async set(db, value) {
			const parsed = schema.parse(value);
			if (parsed === null) {
				await db.delete(setting).where(eq(setting.key, key));
				return;
			}
			await db
				.insert(setting)
				.values({ key, value: parsed })
				.onConflictDoUpdate({ target: setting.key, set: { value: parsed, updatedAt: new Date() } });
		}
	};
}

type Values<S extends readonly Setting<unknown>[]> = {
	[K in keyof S]: S[K] extends Setting<infer T> ? T : never;
};

export async function readSettings<const S extends readonly Setting<unknown>[]>(
	db: Db,
	settings: S
): Promise<Values<S>> {
	const rows = await db
		.select({ key: setting.key, value: setting.value })
		.from(setting)
		.where(
			inArray(
				setting.key,
				settings.map((entry) => entry.key)
			)
		);
	const stored = new Map(rows.map((row) => [row.key, row.value]));

	return settings.map((entry) => entry.read(stored.get(entry.key))) as Values<S>;
}
