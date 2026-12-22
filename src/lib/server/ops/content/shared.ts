import { eq } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { pickTranslations } from '../../admin/actions';
import { getConfig } from '../../config';
import type { Db } from '../../db';
import {
	answer,
	answerCategory,
	certification,
	control,
	controlGroup,
	document,
	documentCategory,
	ndaTemplate,
	ndaTemplateVersion,
	postureStatement,
	subprocessor,
	updatePost
} from '../../db/schema';
import { freeSlug, slugFrom } from '../../slug';
import { nameOf } from '#lib/admin/names.ts';
import { OpError } from '../errors';

type Versioned =
	| typeof control
	| typeof answer
	| typeof controlGroup
	| typeof documentCategory
	| typeof answerCategory
	| typeof certification
	| typeof subprocessor
	| typeof postureStatement
	| typeof document
	| typeof updatePost
	| typeof ndaTemplate
	| typeof ndaTemplateVersion;

export const expectedUpdatedAt = z.iso.datetime({ offset: true });

/** Compared to the millisecond: the column holds microseconds, which the driver drops. */
export async function lockCurrent<T extends Versioned>(
	db: Db,
	table: T,
	id: string,
	expected: string
): Promise<T['$inferSelect']> {
	const [row] = (await db
		.select()
		.from(table as Versioned)
		.where(eq(table.id, id))
		.for('update')) as T['$inferSelect'][];
	if (!row) throw new OpError('not_found');
	if (row.updatedAt.getTime() !== Date.parse(expected)) {
		throw new OpError('conflict', { field: 'expectedUpdatedAt', reason: 'stale' });
	}
	return row;
}

export const deleteInput = z.object({
	id: z.string().uuid(),
	expectedUpdatedAt: expectedUpdatedAt.optional()
});

/**
 * Refuses a stale version instead of replacing it with the server's: once confirmed, the change
 * would overwrite an edit the agent never saw.
 */
export function pinUpdatedAt<I extends { expectedUpdatedAt?: string }>(
	input: I,
	current: { updatedAt: Date } | null
): I {
	if (!current) return input;
	if (
		input.expectedUpdatedAt !== undefined &&
		Date.parse(input.expectedUpdatedAt) !== current.updatedAt.getTime()
	) {
		throw new OpError('conflict', { field: 'expectedUpdatedAt', reason: 'stale' });
	}
	return { ...input, expectedUpdatedAt: current.updatedAt.toISOString() };
}

/** int4: a larger integer would be a Postgres error, not a field's refusal. */
export const positionField = z.int32();

export const TRANSLATION_MAX = 20_000;
export const AGREEMENT_BODY_MAX = 200_000;
export const SHORT_TEXT_MAX = 200;
export const ID_LIST_MAX = 200;
export const URL_MAX = 2_000;

export const QUESTION_MAX = 2_000;
export const VARIANT_QUESTION_MAX = 500;
/** Search folds the variants into one tsvector, and past Postgres' 1 MB limit every search fails. */
export const VARIANTS_MAX = 200;
export const ANSWER_REFERENCES_MAX = 20;
export const FRAMEWORK_REFS_MAX = 50;

/** No NUL: a `text` column cannot hold one. */
export const textField = (max: number) =>
	z
		.string()
		.max(max)
		.refine((value) => !value.includes('\u0000'), {
			message: 'must not contain a NUL character',
			params: { reason: 'nul' }
		});

export const idListField = z.array(z.string().uuid()).max(ID_LIST_MAX);

export const translationsInput = z.record(
	z.string(),
	z.record(z.string(), textField(TRANSLATION_MAX))
);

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

export function withIsoUpdatedAt<T extends { updatedAt: Date }>(
	row: T
): Omit<T, 'updatedAt'> & { updatedAt: string } {
	return { ...row, updatedAt: row.updatedAt.toISOString() };
}

export const optionalDate = z.iso.date().nullable();

export const optionalText = (max: number) => textField(max).trim().min(1).nullable();

/** Only http(s): an agent edits this unconfirmed, and a `javascript:` link would run on the portal. */
export const webAddress = optionalText(URL_MAX).refine(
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

/** Sets, not length plus includes: `[a, a]` against `[a, b]` would pass that. */
export function sameSet(a: readonly unknown[], b: readonly unknown[]): boolean {
	const left = new Set(a);
	const right = new Set(b);
	return left.size === right.size && [...left].every((item) => right.has(item));
}

function sameValue(a: unknown, b: unknown): boolean {
	if (Array.isArray(a) && Array.isArray(b)) return sameSet(a, b);
	return a === b;
}

/** A flag change must travel alone: the person confirms only what the description says. */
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

export function changesOf<I extends object, C extends object>(
	input: I,
	current: C,
	fields: Partial<Record<keyof I & keyof C, string>>,
	ids: readonly (keyof I & keyof C)[] = []
): string[] {
	return (Object.entries(fields) as [keyof I & keyof C, string][])
		.filter(([key]) => !sameValue(input[key], current[key]))
		.map(([key, word]) =>
			ids.includes(key)
				? `${word} changed`
				: `${word} from ${shownValue(current[key])} to ${shownValue(input[key])}`
		);
}

function shownValue(value: unknown): string {
	if (value === null || value === undefined || value === '') return 'none';
	return typeof value === 'string' ? quoted(value, 'none') : String(value);
}

export const reviewedChange = (item: string, changes: readonly string[]) =>
	`Change the ${item}: ${changes.join('; ')}`;

export const reviewedText = (item: string, locales: Iterable<string>) =>
	`Change the text of the ${item} in ${[...locales].join(', ')}`;

export async function namesOf(
	db: Db,
	owner: PgColumn,
	field: PgColumn,
	id: string
): Promise<Record<string, string>> {
	const table = owner.table as PgTable & { locale: PgColumn };
	const rows = await db
		.select({ locale: table.locale, name: field })
		.from(table)
		.where(eq(owner, id));
	return Object.fromEntries(rows.map((row) => [row.locale as string, row.name as string]));
}

export function namesFromInput(
	values: Map<string, Record<string, string | null>>,
	field: string
): Record<string, string> {
	return Object.fromEntries([...values].map(([locale, entry]) => [locale, entry[field] ?? '']));
}

export function nameFor(names: Record<string, string>, locale: string): string | null {
	return nameOf(names, locale, getConfig().defaultLocale);
}

export function named(names: Record<string, string>, locale: string, slug: string): string {
	return quoted(nameFor(names, locale), slug);
}

const QUOTED_MAX = 80;

/**
 * An agent may have written the name: bidi controls, line breaks and quotes in it could forge the
 * sentence the person confirms.
 */
export function quoted(name: string | null, slug: string): string {
	if (!name) return slug;
	const line = name
		.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
		.replace(/[\s\u0000-\u001f\u007f]+/g, ' ')
		.replace(/[\u201c\u201d]/g, '"')
		.trim();
	const chars = [...line];
	const shown =
		chars.length > QUOTED_MAX ? `${chars.slice(0, QUOTED_MAX).join('').trimEnd()}\u2026` : line;
	return shown ? `\u201c${shown}\u201d` : slug;
}

/** Never half a surrogate pair, which jsonb refuses. */
export function auditName(names: Record<string, string>): string | undefined {
	const name = nameFor(names, getConfig().defaultLocale);
	return name === null ? undefined : name.slice(0, SHORT_TEXT_MAX).replace(/[\ud800-\udbff]$/, '');
}

export async function createSlug(
	db: Db,
	column: PgColumn,
	given: string | undefined,
	name: string | null | undefined
): Promise<string> {
	if (given) return given;
	const base = name ? slugFrom(name) : '';
	if (!base) {
		throw new OpError('invalid', {
			field: 'slug',
			detail: `give a slug, or a name in the default locale (${getConfig().defaultLocale}) to make one from`
		});
	}
	return freeSlug(db, column, base);
}
