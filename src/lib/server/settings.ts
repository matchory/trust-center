import { eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import { setting } from './db/schema';
import type { Db } from './db';

/**
 * One operator setting: a row of `setting`, its shape, and what it reads as when
 * there is no row.
 *
 * A stored value that fails validation reads as the fallback rather than
 * throwing. It is reachable only by editing the table by hand, and a malformed
 * value must not take down every page that reads it.
 *
 * `null` is a value only where the schema admits it, and writing it deletes the
 * row: drizzle sends a JS `null` as SQL NULL, which `setting.value`'s NOT NULL
 * refuses, and "no row" is already what the getter reads as none.
 */
export interface Setting<T> {
	readonly key: string;
	/** What a stored value, or the absence of one, reads as. */
	read(stored: unknown): T;
	get(db: Db): Promise<T>;
	/** Validates before writing, so a caller cannot store what `read` would refuse. */
	set(db: Db, value: T): Promise<void>;
}

/**
 * `fallback` is a function where it comes from the environment
 * (`ACCESS_GRANT_DEFAULT_DAYS`), so defining a setting never reads config:
 * importing the module must work in an empty build environment.
 */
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

/** Several settings in one round trip, in the order asked. */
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
