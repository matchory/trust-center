import { m } from '#lib/paraglide/messages.js';
import type { DocumentTier } from '../../../content-types';
import type { Locale, Word } from '../sentences';
import { SHORT_TEXT_MAX, TRANSLATION_MAX } from '../../../bounds';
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

/** The content tables whose rows an operation updates under `expectedUpdatedAt`. */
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
export async function lockCurrent<T extends Versioned>(
	db: Db,
	table: T,
	id: string,
	expected: string
): Promise<T['$inferSelect']> {
	// The row is returned so a caller that decides on it reads what it locked
	// rather than reading it a second time.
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
 * with the state the description was written from. A pending delete names the
 * row by a slug read when it was asked for, so without it an agent could
 * rename a row for the asking, rename it back, and have its person confirm
 * deleting something they never saw named.
 *
 * A version the agent sent must be that one. It may not supply the version
 * it is about to produce, and one it read before somebody else's edit is a
 * conflict, not a request: replaced by the server's, the stale change would
 * wait for a person and, confirmed, overwrite the edit it never saw. Only a
 * call that sends none (a delete) has the server's pinned.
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

/**
 * The sizes an operation accepts. The console's forms and the `text` columns
 * behind them set none, and a person pasting into a form is bounded by
 * patience; an agent is not, and what it writes is rendered on a public page
 * and read back by every `list`. A translated field is the long one (an FAQ
 * answer, a control's description); a short one is a label a list prints on
 * one line.
 */
// Defined beside the console's forms, which set the same `maxlength`.
export { TRANSLATION_MAX, SHORT_TEXT_MAX };
/**
 * A version's text per locale. A whole agreement runs past `TRANSLATION_MAX`,
 * and the console has always accepted any length here, so the bound is set
 * where no real agreement reaches it while an agent's text stays bounded.
 */
export const AGREEMENT_BODY_MAX = 200_000;
export const ID_LIST_MAX = 200;
/**
 * A list's whole order, which a reorder must name in full: a type's every row,
 * so the bound is set past any real list rather than at a form's checkbox count.
 */
export const ORDER_LIST_MAX = 1_000;
/** A link, which outgrows a label: 2,000 is what browsers and servers agree to carry. */
export const URL_MAX = 2_000;

/**
 * A questionnaire's question, as search, an outcome, a gap and an import take
 * it, and as the new-answer form is pre-filled with it.
 */
export const QUESTION_MAX = 2_000;
/**
 * The longest variant `answers.add_variant` takes; a longer question is still
 * recorded as an outcome but is not worth keeping as a phrasing.
 */
export const VARIANT_QUESTION_MAX = 500;
/**
 * The most variants one answer holds. Search folds an answer's variants into
 * one tsvector, and past Postgres' 1 MB limit for one every search fails, not
 * just this answer's; 200 of at most 500 characters stays well under it.
 * Counted, not locked: two adds at once can pass it by one, which the bound in
 * `searchLibrary` absorbs.
 */
export const VARIANTS_MAX = 200;
/** The most controls, documents and certifications one answer cites. */
export const ANSWER_REFERENCES_MAX = 20;
/** The most framework questions one answer is mapped to. */
export const FRAMEWORK_REFS_MAX = 50;

/**
 * Free text for a `text` column, up to `max` characters. No NUL, which the
 * column cannot hold (22021), which would reach the caller as a fault rather
 * than as the field at fault.
 */
export const textField = (max: number) =>
	z
		.string()
		.max(max)
		// The reason, not the message, is what a page tells a length refusal by.
		.refine((value) => !value.includes('\u0000'), {
			message: 'must not contain a NUL character',
			params: { reason: 'nul' }
		});

/** A complete set of ids, as an editor submits its checkboxes. */
export const idListField = z.array(z.string().uuid()).max(ID_LIST_MAX);

/** A reorder's ids, and the order it last read: every row of the list it orders. */
export const orderListField = z.array(z.string().uuid()).max(ORDER_LIST_MAX);

/** `{ locale: { field: value } }`, the JSON counterpart of the console's `field.locale` inputs. */
export const translationsInput = z.record(
	z.string(),
	z.record(z.string(), textField(TRANSLATION_MAX))
);

/** The refusal of a stored text sent empty, beside the field and locale it was sent on. */
export const EMPTIED = {
	detail: 'a translation cannot be removed by emptying it',
	reason: 'not_removable'
} as const;

/** The locales an item has a translation in; `owner` is the translation table's column naming it. */
export async function storedLocales(db: Db, owner: PgColumn, id: string): Promise<string[]> {
	const { locale } = owner.table as PgTable & { locale: PgColumn };
	return Object.keys(await namesOf(db, owner, locale, id));
}

/**
 * The console's translation rules over an operation's input: an empty locale
 * skipped, a half-filled one refused naming the field and the locale, an
 * optional field left empty stored as null. A locale this deployment does not
 * enable is refused rather than silently dropped. For an item that exists,
 * `readTranslationChange` checks what it already has as well.
 */
export function readTranslationInput(
	translations: Record<string, Record<string, string>>,
	opts: { required: readonly string[]; optional?: readonly string[] },
	stored: readonly string[] = []
): Map<string, Record<string, string | null>> {
	const { locales } = getConfig();
	const unknown = Object.keys(translations).find((locale) => !locales.includes(locale));
	if (unknown) {
		throw new OpError('invalid', { locale: unknown, detail: `locale ${unknown} is not enabled` });
	}

	const result = pickTranslations(
		(locale, field) => translations[locale]?.[field] ?? null,
		locales,
		opts,
		stored
	);
	if ('missing' in result) {
		const { field, locale, message } = result.missing;
		throw new OpError('invalid', {
			field,
			locale,
			...(message === 'not-removable' ? EMPTIED : { detail: 'required' })
		});
	}
	return result.values;
}

/** A type's table, its translated fields, and its translation table's column naming the item. */
export interface TranslatedFields {
	table: Versioned;
	owner: PgColumn;
	required: readonly string[];
	optional?: readonly string[];
}

/**
 * `readTranslationInput` over an item's own row: a locale it already has a
 * translation in cannot be sent empty. Every write of an existing item's
 * translations reads its input through here, in `run` and once more in
 * `current`, so what `run` would refuse is refused when an agent asks and never
 * put to its person.
 *
 * The row is locked and the caller's version checked here, not by each caller:
 * a call from before the translation was added is out of date, and told
 * instead that it cannot remove a text it never saw, it would not read again.
 */
export async function readTranslationChange(
	db: Db,
	input: {
		id: string;
		expectedUpdatedAt: string;
		translations: Record<string, Record<string, string>>;
	},
	fields: TranslatedFields
): Promise<Map<string, Record<string, string | null>>> {
	const { id, translations } = input;
	await lockCurrent(db, fields.table, id, input.expectedUpdatedAt);
	return readTranslationInput(translations, fields, await storedLocales(db, fields.owner, id));
}

/** What every operation that writes an existing item's translations says of an empty one. */
export const NOT_REMOVABLE =
	'A translation cannot be removed: one that exists is refused when sent with its required texts empty.';

/** The admin shapes carry `updatedAt` as a Date; an operation's output is JSON. */
export function withIsoUpdatedAt<T extends { updatedAt: Date }>(
	row: T
): Omit<T, 'updatedAt'> & { updatedAt: string } {
	return { ...row, updatedAt: row.updatedAt.toISOString() };
}

/** A date the record may lack: `YYYY-MM-DD`, or null for none. */
export const optionalDate = z.iso.date().nullable();

/** A text the record may lack. An empty string is not "none": the console's adapter maps it to null. */
export const optionalText = (max: number) => textField(max).trim().min(1).nullable();

/**
 * A link the portal renders as an `href`, or null. Only `https:` and `http:`:
 * an agent edits a published row's link without a person confirming, and a
 * `javascript:` or `data:` address there runs on the public page. `http:` stays
 * because the console's `type="url"` field has always accepted it.
 */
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

/** Every row of a list, each once: what a reorder must name (a duplicate shortens the set). */
export const sameMembers = (ids: readonly string[], order: readonly string[]) =>
	ids.length === order.length && sameSet(ids, order);

export const sameOrder = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((id, index) => b[index] === id);

/**
 * Refuses a reorder whose ids are not exactly the list's, each once. Run by
 * a reorder's `pin` as well as its `run`: a list that can never apply is
 * refused when the agent sends it, never queued for a person to confirm a
 * sentence about ids nothing names.
 */
export function requireEvery(
	ids: readonly string[],
	order: readonly string[],
	field: string,
	detail: string
): void {
	if (!sameMembers(ids, order)) throw new OpError('precondition', { field, detail });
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

/**
 * Every field the call moves, so what the person confirms is the whole call. An
 * id means nothing to a person, so one in `ids` is named without its value.
 */
export function changesOf<I extends object, C extends object>(
	input: I,
	current: C,
	fields: Partial<Record<keyof I & keyof C, Word>>,
	ids: readonly (keyof I & keyof C)[] = [],
	locale: Locale = 'en',
	words: Partial<Record<keyof I & keyof C, Record<string, Word>>> = {}
): string[] {
	// A stored value the console has a word for is named by that word.
	const shown = (key: keyof I & keyof C, value: unknown) =>
		shownValue(
			typeof value === 'string' ? (words[key]?.[value]?.({}, { locale }) ?? value) : value,
			locale
		);
	return (Object.entries(fields) as [keyof I & keyof C, Word][])
		.filter(([key]) => !sameValue(input[key], current[key]))
		.map(([key, word]) => {
			const field = word({}, { locale });
			return ids.includes(key)
				? m.pending_change_unnamed({ field }, { locale })
				: m.pending_change_value(
						{
							field,
							from: shown(key, current[key]),
							to: shown(key, input[key])
						},
						{ locale }
					);
		});
}

/** A value in a pending action's sentence; a string may be the agent's, so it is `quoted`. */
function shownValue(value: unknown, locale: Locale): string {
	const none = m.pending_none({}, { locale });
	if (value === null || value === undefined || value === '') return none;
	return typeof value === 'string' ? quoted(value, none) : String(value);
}

export const reviewedChange = (item: string, changes: readonly string[], locale: Locale) =>
	m.pending_change({ item, changes: changes.join('; ') }, { locale });

/** The text is too long for a sentence, so the Agents page shows it beside this. */
export const reviewedText = (item: string, locales: Iterable<string>, locale: Locale) =>
	m.pending_change_text({ item, locales: [...locales].join(', ') }, { locale });

const TIER_WORD: Record<DocumentTier, Word> = {
	public: m.pending_tier_public,
	request: m.pending_tier_request,
	nda: m.pending_tier_nda
};

/** A published document's or answer's move between tiers. */
export function tierChange(item: string, from: string, to: DocumentTier, locale: Locale): string {
	if (to === 'public') return m.pending_tier_make_public({ item }, { locale });
	const tier = TIER_WORD[to]({}, { locale });
	return from === 'public'
		? m.pending_tier_leave_public({ item, tier }, { locale })
		: m.pending_tier_move(
				{ item, from: TIER_WORD[from as DocumentTier]({}, { locale }), tier },
				{ locale }
			);
}

/** The names of a reorder's rows, in its order. */
export const listed = (
	ids: readonly string[],
	labels: ReadonlyMap<string, string> | undefined,
	locale: Locale
) => ids.map((id) => labels?.get(id) ?? m.pending_unknown({}, { locale })).join(', ');

/**
 * An item's name per locale, from its translation table: what a person reads
 * an item by, which the slug is not (the console names things, it does not
 * slug them). The table is the owner column's own.
 */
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

/** `{ locale: field }` from a create's or `set_translations`' parsed input. */
export function namesFromInput(
	values: Map<string, Record<string, string | null>>,
	field: string
): Record<string, string> {
	return Object.fromEntries([...values].map(([locale, entry]) => [locale, entry[field] ?? '']));
}

/** The name for `locale` by the console's one rule (`nameOf`). */
export function nameFor(names: Record<string, string>, locale: string): string | null {
	return nameOf(names, locale, getConfig().defaultLocale);
}

/**
 * An item as a pending action's sentence names it: its name in quotes, or its
 * slug when it has none yet. The sentence is fixed when the agent asks, so the
 * name is read in the caller's locale and stays in that one.
 */
export function named(names: Record<string, string>, locale: string, slug: string): string {
	return quoted(nameFor(names, locale), slug);
}

/** How much of a name a pending action's sentence quotes. */
const QUOTED_MAX = 80;

/**
 * `named` for a type whose name is one untranslated column (a framework, a company).
 *
 * The agent asking may have written the name itself, freely, and the sentence
 * is what the person confirms. So the name is one line, bounded, stripped of
 * bidi controls that would reorder the sentence around it, and cannot close
 * its own quotes: otherwise a title could carry a second sentence of its own.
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

/**
 * The name an audit event records beside the slug: the default locale's, as
 * it read on the day, bounded like any short text. Staff-written content,
 * never a requester's data, so the meta invariant holds. The cut never leaves
 * half a surrogate pair: `meta` is jsonb, and Postgres refuses a lone one.
 */
export function auditName(names: Record<string, string>): string | undefined {
	const name = nameFor(names, getConfig().defaultLocale);
	return name === null ? undefined : name.slice(0, SHORT_TEXT_MAX).replace(/[\ud800-\udbff]$/, '');
}

/**
 * The slug a create writes: the one given, or one made from the name in the
 * default locale. Refused on `slug` when there is neither, or when nothing in
 * the name can be part of an address.
 */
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
