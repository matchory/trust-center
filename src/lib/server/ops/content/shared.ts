import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { pickTranslations } from '../../admin/actions';
import { getConfig } from '../../config';
import type { Db } from '../../db';
import {
	answer,
	certification,
	control,
	controlGroup,
	document,
	documentCategory,
	postureStatement,
	subprocessor
} from '../../db/schema';
import { OpError } from '../errors';

/** The content tables whose rows an operation updates under `expectedUpdatedAt`. */
type Versioned =
	| typeof control
	| typeof answer
	| typeof controlGroup
	| typeof documentCategory
	| typeof certification
	| typeof subprocessor
	| typeof postureStatement
	| typeof document;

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

/** `{ locale: { field: value } }`, the JSON counterpart of the console's `field.locale` inputs. */
export const translationsInput = z.record(z.string(), z.record(z.string(), z.string()));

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

/** A date the record may lack: `YYYY-MM-DD`, or null for none. */
export const optionalDate = z.iso.date().nullable();

/** A text the record may lack. An empty string is not "none": the console's adapter maps it to null. */
export const optionalText = z.string().trim().min(1).nullable();

/**
 * A link the portal renders as an `href`, or null. Only `https:` and `http:`:
 * an agent edits a published row's link without a person confirming, and a
 * `javascript:` or `data:` address there runs on the public page. `http:` stays
 * because the console's `type="url"` field has always accepted it.
 */
export const webAddress = optionalText.refine(
	(value) => {
		if (value === null) return true;
		try {
			return ['https:', 'http:'].includes(new URL(value).protocol);
		} catch {
			return false;
		}
	},
	{ message: 'an http or https address' }
);

/**
 * Set equality over a list: order and repeats are no change. Length-plus-includes
 * is not that: `[a, a]` against `[a, b]` passes it, and a writer that dedupes
 * (`setDocumentGroups`) then drops `b` under a confirmation that never named it.
 */
export function sameSet(a: readonly unknown[], b: readonly unknown[]): boolean {
	const left = new Set(a);
	const right = new Set(b);
	return left.size === right.size && [...left].every((item) => right.has(item));
}

function sameValue(a: unknown, b: unknown): boolean {
	if (Array.isArray(a) && Array.isArray(b)) return sameSet(a, b);
	return a === b;
}

/**
 * The agent mode for a record whose published flag is a person's decision
 * (operations spec §Agent modes): `allowed` when the flag is unchanged,
 * `confirm` when only the flag changes. What the person confirms must be
 * exactly what the description says, so a flag change that also rewrites
 * another field in `compare` is refused, and the agent makes its other
 * changes first (they need nobody) and asks for the publish alone.
 */
export function publishOnly<I extends object, C extends object>(
	input: I,
	current: C | null,
	opts: {
		published: (row: I | C) => boolean;
		compare: readonly (keyof I & keyof C)[];
		field: string;
	}
): 'allowed' | 'confirm' {
	if (!current || opts.published(input) === opts.published(current)) return 'allowed';
	if (opts.compare.some((key) => !sameValue(input[key], current[key]))) {
		throw new OpError('invalid', {
			field: opts.field,
			detail:
				'publishing or withdrawing must change nothing else; save the other changes first, then ask for the publish alone'
		});
	}
	return 'confirm';
}
