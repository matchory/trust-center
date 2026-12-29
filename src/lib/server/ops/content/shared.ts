import { m } from '#lib/paraglide/messages.js';
import type { DocumentTier } from '../../../content-types';
import type { Locale, Word } from '../sentences';
import { languageList, readableIn } from '../../../i18n/locale';
import { SHORT_TEXT_MAX, TRANSLATION_MAX } from '../../../bounds';
import { eq, inArray } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { pickTranslations } from '../../admin/actions';
import { groupByKey } from '../../collections';
import { getConfig } from '../../config';
import type { Db } from '../../db';
import { toLf } from '../../http/read-form';
import {
	accessGroup,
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

export type Versioned =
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
	| typeof ndaTemplateVersion
	| typeof accessGroup;

/** `no key update` for a row others refer to while they hold a row the same call locks next. */
export type LockStrength = 'update' | 'no key update';

export const expectedUpdatedAt = z.iso.datetime({ offset: true });

/** Compared to the millisecond: the column holds microseconds, which the driver drops. */
export async function lockCurrent<T extends Versioned>(
	db: Db,
	table: T,
	id: string,
	expected: string,
	strength: LockStrength = 'update'
): Promise<T['$inferSelect']> {
	const [row] = (await db
		.select()
		.from(table as Versioned)
		.where(eq(table.id, id))
		.for(strength)) as T['$inferSelect'][];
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

export { TRANSLATION_MAX, SHORT_TEXT_MAX };
export const AGREEMENT_BODY_MAX = 200_000;
export const ID_LIST_MAX = 200;
/** No smaller than `IMPORT_ROWS_MAX`: one import may put that many answers into a category. */
export const ORDER_LIST_MAX = 2_000;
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

export const orderListField = z.array(z.string().uuid()).max(ORDER_LIST_MAX);

export const translationsInput = z.record(
	z.string(),
	z.record(z.string(), textField(TRANSLATION_MAX))
);

export const EMPTIED = {
	detail: 'a translation cannot be removed by emptying it',
	reason: 'not_removable'
} as const;

export function readTranslationInput(
	translations: Record<string, Record<string, string>>,
	opts: { required: readonly string[]; optional?: readonly string[] },
	stored: readonly string[] = []
): TranslationValues {
	const { locales } = getConfig();
	const unknown = Object.keys(translations).find((locale) => !locales.includes(locale));
	if (unknown) {
		throw new OpError('invalid', { locale: unknown, detail: `locale ${unknown} is not enabled` });
	}
	const fields = [...opts.required, ...(opts.optional ?? [])];
	for (const [locale, texts] of Object.entries(translations)) {
		const field = Object.keys(texts).find((key) => !fields.includes(key));
		if (field) {
			throw new OpError('invalid', {
				field,
				locale,
				detail: `no such text; the texts are ${fields.join(', ')}`
			});
		}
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

export type TranslationValues = Map<string, Record<string, string | null>>;

export interface TranslatedFields<T extends Versioned = Versioned> {
	table: T;
	lock?: LockStrength;
	owner: PgColumn;
	required: readonly string[];
	optional?: readonly string[];
}

/** A text written through the API may hold CRLF, which a form posts back as LF: no edit. */
export const sameText = (was: string | null | undefined, now: string | null | undefined) =>
	toLf(was ?? '') === toLf(now ?? '');

/**
 * Also for `current`, so no person is asked to confirm what `run` refuses. The version comes first:
 * a stale caller must hear that, not that it cannot remove a text it never saw.
 */
export async function readTranslationChange<T extends Versioned>(
	db: Db,
	input: {
		id: string;
		expectedUpdatedAt: string;
		translations: Record<string, Record<string, string>>;
	},
	fields: TranslatedFields<T>
): Promise<{ row: T['$inferSelect']; stored: string[]; changed: TranslationValues }> {
	const row = await lockCurrent(db, fields.table, input.id, input.expectedUpdatedAt, fields.lock);
	const texts = (await db.select().from(fields.owner.table).where(eq(fields.owner, input.id))) as ({
		locale: string;
	} & Record<string, string | null>)[];
	const stored = new Map(texts.map((text) => [text.locale, text]));
	const values = readTranslationInput(input.translations, fields, [...stored.keys()]);
	const changed = [...values].filter(([locale, entry]) => {
		const was = stored.get(locale);
		for (const field of fields.optional ?? []) {
			if (input.translations[locale]![field] === undefined) entry[field] = was?.[field] ?? null;
		}
		return !was || Object.entries(entry).some(([field, text]) => !sameText(was[field], text));
	});
	return { row, stored: [...stored.keys()], changed: new Map(changed) };
}

/** The locales whose readers find a text among these. */
export function shownIn(textLocales: readonly string[]): string[] {
	const { locales, defaultLocale } = getConfig();
	return readableIn(textLocales, locales, defaultLocale);
}

export interface NewTexts {
	added: string[];
	rewrites: boolean;
	/** The locales whose readers had no text and now have one. */
	readers: string[];
}

export function newTexts(stored: readonly string[], changed: TranslationValues): NewTexts {
	const before = shownIn(stored);
	const added = [...changed.keys()].filter((locale) => !stored.includes(locale));
	return {
		added,
		rewrites: added.length < changed.size,
		readers: shownIn([...stored, ...added]).filter((locale) => !before.includes(locale))
	};
}

/** For what the portal shows as soon as it has a text: the first one shows it. */
export function firstTextMode({ readers, rewrites }: NewTexts): 'allowed' | 'confirm' {
	if (readers.length === 0) return 'allowed';
	if (rewrites) {
		throw new OpError('invalid', {
			field: 'translations',
			detail:
				'a text that makes published content appear must be the only text changed; save the changes to the other languages first'
		});
	}
	return 'confirm';
}

export const textWords = ({ added, readers }: NewTexts, locale: Locale) => ({
	languages: languageList(added, locale),
	readers: languageList(readers, locale)
});

export interface MovedReaders {
	gained: string[];
	lost: string[];
}

/**
 * For what the portal lists under its category or group, and only to those who can read that name.
 * Without a target it is `run` that refuses the move.
 */
export function movedReaders(
	texts: Record<string, string>,
	from: Record<string, string>,
	to: Record<string, string> | undefined
): MovedReaders {
	if (!to) return { gained: [], lost: [] };
	const readers = shownIn(Object.keys(texts));
	const before = readers.filter((locale) => shownIn(Object.keys(from)).includes(locale));
	const after = readers.filter((locale) => shownIn(Object.keys(to)).includes(locale));
	return {
		gained: after.filter((locale) => !before.includes(locale)),
		lost: before.filter((locale) => !after.includes(locale))
	};
}

export const changesReaders = ({ gained, lost }: MovedReaders) => gained.length + lost.length > 0;

export const MOVE_ALONE =
	'a move that changes who can read a published item must change nothing else; save the other changes first, then ask for the move alone';

export function moveSentence(
	item: string,
	target: string,
	{ gained, lost }: MovedReaders,
	locale: Locale
): string {
	return [
		m.pending_move({ item, target }, { locale }),
		...(gained.length > 0
			? [m.pending_move_gained({ readers: languageList(gained, locale) }, { locale })]
			: []),
		...(lost.length > 0
			? [m.pending_move_lost({ readers: languageList(lost, locale) }, { locale })]
			: [])
	].join('; ');
}

/** For a request to show an item: without a text it shows nothing yet. */
export const orNoText = (
	change: string,
	readable: boolean,
	locale: Locale,
	note: (inputs: { change: string }, options: { locale: Locale }) => string = m.pending_no_text
) => (readable ? change : note({ change }, { locale }));

export const isReadable = (names: Record<string, string>) => shownIn(Object.keys(names)).length > 0;

export const FIRST_TEXT_WAITS =
	'On a published one, a text in a language whose readers have none yet waits for your person, as it makes the item appear, and it must be the only text the call changes.';

export const notRemovable = (plural: string) =>
	`Emptying a translation does not remove it: one that exists is refused when sent with its required texts empty. ${plural}.delete_translation removes one.`;

export function withIsoUpdatedAt<T extends { updatedAt: Date }>(
	row: T
): Omit<T, 'updatedAt'> & { updatedAt: string } {
	return { ...row, updatedAt: row.updatedAt.toISOString() };
}

export const reviewIntervalField = z.number().int().min(1).max(1095).nullable();

export const reviewInput = {
	ownerStaffId: z.string().uuid().nullable(),
	reviewIntervalDays: reviewIntervalField
};

export const reviewOutput = {
	ownerStaffId: z.string().nullable(),
	reviewIntervalDays: z.number().nullable(),
	reviewedAt: z.string().nullable()
};

export const reviewWords = {
	ownerStaffId: m.pending_field_owner,
	reviewIntervalDays: m.pending_field_review_interval
};

export const withIsoDates = <T extends { updatedAt: Date; reviewedAt: Date | null }>(row: T) => ({
	...withIsoUpdatedAt(row),
	reviewedAt: row.reviewedAt?.toISOString() ?? null
});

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

export const sameMembers = (ids: readonly string[], order: readonly string[]) =>
	ids.length === order.length && sameSet(ids, order);

export const sameOrder = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((id, index) => b[index] === id);

/** For `pin` as well as `run`: a list that can never apply must not wait for a person. */
export function requireEvery(
	ids: readonly string[],
	order: readonly string[],
	field: string,
	detail: string
): void {
	if (!sameMembers(ids, order)) throw new OpError('precondition', { field, detail });
}

export const orderInput = { ids: orderListField, expectedOrder: orderListField.optional() };

interface OrderInput {
	ids: string[];
	expectedOrder?: string[];
}

export function requireOrder(input: OrderInput, order: readonly string[], detail: string): void {
	if (input.expectedOrder && !sameOrder(input.expectedOrder, order)) {
		throw new OpError('conflict', { field: 'expectedOrder' });
	}
	requireEvery(input.ids, order, 'ids', detail);
}

export const pinOrder =
	(detail: string) =>
	<I extends OrderInput>(input: I, current: { order: string[] } | null): I => {
		if (!current) return input;
		requireOrder(input, current.order, detail);
		return { ...input, expectedOrder: current.order };
	};

/** The `updatedAt` a caller last read of some rows of a list. */
export const versionsField = (max: number) =>
	z
		.array(z.object({ id: z.uuid(), updatedAt: expectedUpdatedAt }))
		.max(max)
		.optional();

export function requireVersions(
	expected: readonly { id: string; updatedAt: string }[] | undefined,
	rows: readonly { id: string; updatedAt: Date }[],
	field = 'expectedVersions'
): void {
	const versions = new Map(rows.map((row) => [row.id, row.updatedAt.getTime()]));
	if (expected?.some((row) => versions.get(row.id) !== Date.parse(row.updatedAt))) {
		throw new OpError('conflict', { field, reason: 'stale' });
	}
}

export const versionsOf = (rows: readonly { id: string; updatedAt: Date }[]) =>
	rows.map(({ id, updatedAt }) => ({ id, updatedAt: updatedAt.toISOString() }));

export const movesPublished = (
	input: OrderInput,
	current: { order: string[]; published: ReadonlySet<string> } | null
): boolean =>
	!!current &&
	sameMembers(input.ids, current.order) &&
	input.ids.some((id, index) => current.published.has(id) && current.order[index] !== id);

function sameValue(a: unknown, b: unknown): boolean {
	if (Array.isArray(a) && Array.isArray(b)) return sameSet(a, b);
	if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
	return a === b;
}

/** `Apart` names what the caller handles on its own. */
export type SettingOf<I, Apart extends keyof I = never> = Exclude<
	keyof I,
	'id' | 'expectedUpdatedAt' | Apart
>;

export const keysOf = <K extends PropertyKey>(fields: Record<K, unknown>) =>
	Object.keys(fields) as K[];

export const changedAmong = <I extends object, C extends object, K extends keyof I & keyof C>(
	fields: Record<K, unknown>,
	input: I,
	current: C
): K[] => keysOf(fields).filter((key) => !sameValue(input[key], current[key]));

/** Whether a save would leave every one of these settings as the row has it. */
export const keepsAll = <C extends object>(values: { [K in keyof C]?: C[K] }, row: C): boolean =>
	(Object.keys(values) as (keyof C)[]).every((key) => sameValue(values[key], row[key]));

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
	fields: Partial<Record<keyof I & keyof C, Word>>,
	ids: readonly (keyof I & keyof C)[] = [],
	locale: Locale = 'en',
	words: Partial<Record<keyof I & keyof C, Record<string, Word>>> = {}
): string[] {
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

function shownValue(value: unknown, locale: Locale): string {
	const none = m.pending_none({}, { locale });
	if (value === null || value === undefined || value === '') return none;
	return typeof value === 'string' ? quoted(value, none) : String(value);
}

export const reviewedChange = (item: string, changes: readonly string[], locale: Locale) =>
	m.pending_change({ item, changes: changes.join('; ') }, { locale });

export const reviewedText = (item: string, locales: Iterable<string>, locale: Locale) =>
	m.pending_change_text({ item, locales: [...locales].join(', ') }, { locale });

const TIER_WORD: Record<DocumentTier, Word> = {
	public: m.pending_tier_public,
	request: m.pending_tier_request,
	nda: m.pending_tier_nda
};

export function publishInTier(item: string, tier: DocumentTier, locale: Locale): string {
	return tier === 'public'
		? m.pending_publish_everyone({ item }, { locale })
		: m.pending_publish_tier({ item, tier: TIER_WORD[tier]({}, { locale }) }, { locale });
}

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

export const listed = (
	ids: readonly string[],
	labels: ReadonlyMap<string, Label> | undefined,
	locale: Locale
) => ids.map((id) => labels?.get(id)?.(locale) ?? m.pending_unknown({}, { locale })).join(', ');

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

type Names = Record<string, string>;

/** A name as a pending sentence quotes it: each of its languages asks for its own. */
export type Label = (locale: Locale) => string;

/** Every row's names by locale, by id. */
export async function namesByRow(
	db: Db,
	owner: PgColumn,
	field: PgColumn,
	ids: readonly string[]
): Promise<Map<string, Names>> {
	const table = owner.table as PgTable & { locale: PgColumn };
	const texts = await db
		.select({ id: owner, locale: table.locale, name: field })
		.from(table)
		.where(inArray(owner, [...ids]));
	return new Map(
		[...groupByKey(texts, (text) => text.id as string)].map(([id, own]) => [
			id,
			Object.fromEntries(own.map((text) => [text.locale, text.name]))
		])
	);
}

/** Every row's label, by id. */
export async function namedRows(
	db: Db,
	owner: PgColumn,
	field: PgColumn,
	rows: readonly { id: string; slug: string }[]
): Promise<Map<string, Label>> {
	if (rows.length === 0) return new Map();
	const names = await namesByRow(
		db,
		owner,
		field,
		rows.map((row) => row.id)
	);
	return new Map(rows.map(({ id, slug }) => [id, labelled(names.get(id) ?? {}, slug)]));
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

/** `Locale`, not `string`: `ctx.locale` is the caller's, and no sentence is written in it. */
export function named(names: Names, locale: Locale, slug: string): string {
	return quoted(nameFor(names, locale), slug);
}

export const labelled =
	(names: Names, slug: string): Label =>
	(locale) =>
		named(names, locale, slug);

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
