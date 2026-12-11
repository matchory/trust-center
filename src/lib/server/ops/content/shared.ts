import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { pickTranslations } from '../../admin/actions';
import { getConfig } from '../../config';
import type { Db } from '../../db';
import { answer, control } from '../../db/schema';
import { OpError } from '../errors';

/** The content tables whose rows an operation updates under `expectedUpdatedAt`. */
type Versioned = typeof control | typeof answer;

/**
 * The `updated_at` the caller last saw, as the admin shape returns it. Every
 * update takes one (operations spec §Operations, concurrency), so an agent
 * holding an older copy cannot overwrite a person's edit without an error.
 */
export const expectedUpdatedAt = z.iso.datetime({ offset: true });

/**
 * Locks the row and checks the caller saw its current version. Compared to
 * the millisecond, the precision the admin shape reports: `updated_at` holds
 * microseconds when the database's clock wrote it, and the driver drops them.
 */
export async function lockCurrent(
	db: Db,
	table: Versioned,
	id: string,
	expected: string
): Promise<void> {
	const [row] = await db
		.select({ updatedAt: table.updatedAt })
		.from(table)
		.where(eq(table.id, id))
		.for('update');
	if (!row) throw new OpError('not_found');
	if (row.updatedAt.getTime() !== Date.parse(expected)) {
		throw new OpError('conflict', { field: 'expectedUpdatedAt' });
	}
}

/**
 * A delete's input. The version is optional because the console's delete form
 * sends none; a delete that waits for confirmation always carries one, the
 * server's own (`pinUpdatedAt`).
 */
export const deleteInput = z.object({
	id: z.string().uuid(),
	expectedUpdatedAt: expectedUpdatedAt.optional()
});

/**
 * An operation's `pin` for a row under `expectedUpdatedAt`: the version read
 * with the state the description was written from, over anything the agent
 * sent. A pending delete names the row by a slug read when it was asked for,
 * so without it an agent could rename a row for the asking, rename it back,
 * and have its person confirm deleting something they never saw named. An
 * agent's own value is not kept, or it could send the version it is about to
 * produce.
 */
export function pinUpdatedAt<I extends { expectedUpdatedAt?: string }>(
	input: I,
	current: { updatedAt: Date } | null
): I {
	return current ? { ...input, expectedUpdatedAt: current.updatedAt.toISOString() } : input;
}

/**
 * A `position` as its `integer` column holds it. An integer beyond int4 is a
 * valid JSON number and a Postgres error (22003), which would reach the caller
 * as a fault rather than as the field at fault.
 */
export const positionField = z.int32();

/**
 * Free text bound for a `text` column, which cannot hold a NUL (22021): the
 * same reasoning as `positionField`.
 */
export const textField = z
	.string()
	.refine((value) => !value.includes('\u0000'), 'must not contain a NUL character');

/** `{ locale: { field: value } }`, the JSON counterpart of the console's `field.locale` inputs. */
export const translationsInput = z.record(z.string(), z.record(z.string(), textField));

/**
 * The console's translation rules over an operation's input: an empty locale
 * skipped, a half-filled one refused naming the field and the locale, an
 * optional field left empty stored as null. A locale this deployment does not
 * enable is refused rather than silently dropped.
 */
export function readTranslationInput(
	translations: Record<string, Record<string, string>>,
	opts: { required: readonly string[]; optional?: readonly string[] }
): Map<string, Record<string, string | null>> {
	const { locales } = getConfig();
	const unknown = Object.keys(translations).find((locale) => !locales.includes(locale));
	if (unknown) {
		throw new OpError('invalid', { locale: unknown, detail: `locale ${unknown} is not enabled` });
	}

	const result = pickTranslations(
		(locale, field) => String(translations[locale]?.[field] ?? '').trim(),
		locales,
		opts
	);
	if ('missing' in result) {
		throw new OpError('invalid', {
			field: result.missing.field,
			locale: result.missing.locale,
			detail: 'required'
		});
	}
	return result.values;
}

/** The admin shapes carry `updatedAt` as a Date; an operation's output is JSON. */
export function withIsoUpdatedAt<T extends { updatedAt: Date }>(
	row: T
): Omit<T, 'updatedAt'> & { updatedAt: string } {
	return { ...row, updatedAt: row.updatedAt.toISOString() };
}
