import { error, fail } from '@sveltejs/kit';
import type { ActionFailure, RequestEvent } from '@sveltejs/kit';
import type { z } from 'zod';
import { TRANSLATION_MAX } from '../../bounds';
import { recordEvent } from '../audit';
import { getDb } from '../db/instance';
import { pgErrorCode } from '../db/errors';
import { readForm } from '../http/read-form';
import { clientIp } from '../http/client-ip';
import type { Db } from '../db';

/**
 * One shape for every admin action failure, so a form narrows on `field` alone.
 * `message` carries a reason the form cannot derive from the field name — an
 * upload rejected for its type or size is the case that needs it.
 */
export type AdminActionFailure = {
	field: string;
	locale?: string;
	message?: string;
	/**
	 * What a refused create form held, for the form to show again: without
	 * JavaScript the page is rendered anew and its inputs would come back empty.
	 */
	values?: Record<string, string>;
};

/**
 * A submitted form's typed values, by input name, to hand back with a refusal
 * (`values`). Hidden bookkeeping (`_`-prefixed) and files are left out.
 */
export function typedValues(form: FormData): Record<string, string> {
	return Object.fromEntries(
		[...form.entries()].flatMap(([name, value]) =>
			typeof value === 'string' && !name.startsWith('_') ? [[name, value]] : []
		)
	);
}

/**
 * Postgres reports a unique violation as 23505. No route under `src/` handled
 * it before this phase, so typing a slug that already exists returned a 500 for
 * every content type. The asymmetry is what forced the fix: 3a taught the group
 * routes to catch 23503 and not its neighbour, and `nda_template` adds a sixth
 * slugged type.
 *
 * Where the code actually lives is `pgErrorCode`'s problem, and it is not where
 * it looks: Drizzle wraps the driver error, so a check written against
 * `cause.code` never matches.
 *
 * Returns null for anything else, so an unrelated failure still throws rather
 * than being reported to an operator as a bad slug.
 */
export function uniqueViolationField(cause: unknown, field: string): AdminActionFailure | null {
	return pgErrorCode(cause) === '23505' ? { field, message: 'duplicate' } : null;
}

/**
 * The whole of a create action's catch block: report a taken value on `field`,
 * and rethrow anything else.
 *
 * Every slugged create action wants exactly this, and eleven copies of the
 * rethrow is eleven chances to forget it — a `catch` that swallowed an
 * unrelated failure would tell an operator their slug was taken while the real
 * error went unlogged.
 */
export function duplicateFail(cause: unknown, field: string): ActionFailure<AdminActionFailure> {
	const duplicate = uniqueViolationField(cause, field);
	if (!duplicate) throw cause;
	return fail<AdminActionFailure>(409, duplicate);
}

/**
 * A form that did not validate, naming the first field Zod objected to. Every
 * editor answers a bad submission this way, so the page can mark one field;
 * `fallbackField` is for a failure Zod reports with no path.
 */
export function invalidFail(
	error: z.ZodError,
	fallbackField: string
): ActionFailure<AdminActionFailure> {
	return fail<AdminActionFailure>(400, {
		field: String(error.issues[0]?.path[0] ?? fallbackField)
	});
}

/**
 * Meta edits and translation edits are distinct occurrences and get distinct
 * action names. Phase 1 wrote `<type>.updated` for both and distinguished them
 * only by the shape of `meta`, which no audit filter can express. The log is
 * append-only, so this convention is permanent from here.
 */
export function translationAction(type: string): string {
	return `${type}.translation.updated`;
}

/**
 * "Became visible to anyone who asks" is a question worth answering directly,
 * so each content type names the predicate that makes it public. Types with no
 * such notion pass `undefined` and always record `.updated`.
 */
export function resolveMetaAction<T>(
	type: string,
	data: T,
	isPublished: ((data: T) => boolean) | undefined
): string {
	return isPublished?.(data) ? `${type}.published` : `${type}.updated`;
}

/** The slice of a route event these helpers use; keeps them testable. */
type AdminEvent = Pick<RequestEvent, 'request' | 'locals' | 'getClientAddress'> & {
	params: { id: string };
};

interface SaveMetaOptions<S extends z.ZodType> {
	/** Action prefix, e.g. `'answer'` → `answer.updated`. */
	type: string;
	/**
	 * Audit subject type, when it differs from the action prefix. `update` posts
	 * are the case that forced this: their action reads `update.updated` while
	 * their subject is `update_post`, and collapsing the two would silently
	 * rewrite the subject of every existing row's successor.
	 */
	subjectType?: string;
	schema: S;
	/** Pulls the raw values out of the submitted form, before validation. */
	read: (form: FormData) => Record<string, unknown>;
	/**
	 * Performs the write. Deliberately receives `db` rather than closing over it,
	 * so a call site needing more than one statement — controls also replace
	 * their evidence set — does both here instead of forking the helper.
	 *
	 * Answers whether the record exists, as every `update…` function does. A
	 * form posted from a tab left open after the record was deleted changes
	 * nothing, and must not add an `.updated` event to a log that is
	 * append-only.
	 */
	update: (db: Db, id: string, data: z.output<S>) => Promise<boolean>;
	isPublished?: (data: z.output<S>) => boolean;
	/** Overrides what lands in the audit event's `meta`; defaults to the parsed data. */
	meta?: (data: z.output<S>) => Record<string, unknown>;
	/** Field reported when validation fails and Zod names no path. */
	fallbackField: string;
}

/**
 * parse → update → recordEvent, the shape all six content types agreed on.
 * Returns `{ saved: true }` or a `fail()` naming the offending field.
 */
export function saveMetaAction<S extends z.ZodType>(opts: SaveMetaOptions<S>) {
	return async (event: AdminEvent) => {
		const form = await readForm(event.request);
		const parsed = opts.schema.safeParse(opts.read(form));

		if (!parsed.success) return invalidFail(parsed.error, opts.fallbackField);

		const data = parsed.data as z.output<S>;
		const db = getDb();

		let found: boolean;
		try {
			// The write and its event stand or fall together.
			found = await db.transaction(async (tx) => {
				if (!(await opts.update(tx, event.params.id, data))) return false;
				await recordEvent(tx, {
					action: resolveMetaAction(opts.type, data, opts.isPublished),
					actor: { type: 'staff', id: event.locals.staff!.id },
					subjectType: opts.subjectType ?? opts.type,
					subjectId: event.params.id,
					ip: clientIp(event) ?? undefined,
					meta: opts.meta?.(data) ?? (data as Record<string, unknown>)
				});
				return true;
			});
		} catch (cause) {
			// Renaming one row's slug onto another's is the same operator mistake
			// as typing a taken one on a create form, and `fallbackField` already
			// names the field that carries it on every content type.
			return duplicateFail(cause, opts.fallbackField);
		}
		if (!found) error(404, 'Not found');

		return { saved: true };
	};
}

/**
 * Reads `field.<locale>` out of a multi-locale form, for every enabled locale.
 *
 * A locale with none of its required fields filled in is **skipped**, not
 * refused: "not translated" is a normal state the tab strip already marks, and
 * refusing the save would make translating one page a single transaction across
 * every language. A locale filled in halfway is refused, naming both the field
 * and the locale, because that one is a mistake rather than a state.
 *
 * A text past `TRANSLATION_MAX`, or holding a NUL, which no `text` column can,
 * is refused on its field and locale, as an operation's input schema does.
 *
 * Pure, and separate from the action, so it is testable without a database:
 * `stored` is what the record already has, and is passed in.
 */
export function readTranslations(
	form: FormData,
	locales: readonly string[],
	opts: { required: readonly string[]; optional?: readonly string[] },
	stored: readonly string[] = []
): { values: Map<string, Record<string, string | null>> } | { missing: AdminActionFailure } {
	const source = (locale: string, field: string) => {
		const value = form.get(`${field}.${locale}`);
		return value === null ? null : String(value);
	};
	for (const locale of locales) {
		for (const field of [...opts.required, ...(opts.optional ?? [])]) {
			const text = source(locale, field) ?? '';
			if (text.length > TRANSLATION_MAX) return { missing: { field, locale, message: 'too-long' } };
			if (text.includes('\u0000')) return { missing: { field, locale, message: 'nul' } };
		}
	}

	return pickTranslations(source, locales, opts, stored);
}

/**
 * The rules `readTranslations` applies, over any source of values: the
 * console's form, or an operation's JSON input (operations spec §Operations:
 * `set_translations` keeps today's rules). One implementation, so the console
 * and an agent cannot disagree about what a half-filled locale is.
 *
 * A locale is skipped only where that loses nothing. One of the `stored`
 * locales sent empty is somebody clearing a translation, and an optional text
 * without the required ones is text nothing would keep: skipped, either would
 * be answered "saved" with nothing changed. `source` answers null for a field
 * that was not sent, so a stored locale left out stays as it is.
 */
export function pickTranslations(
	source: (locale: string, field: string) => string | null,
	locales: readonly string[],
	opts: { required: readonly string[]; optional?: readonly string[] },
	stored: readonly string[] = []
): { values: Map<string, Record<string, string | null>> } | { missing: AdminActionFailure } {
	const values = new Map<string, Record<string, string | null>>();

	for (const locale of locales) {
		const read = (field: string): string => (source(locale, field) ?? '').trim();
		const optional = opts.optional ?? [];

		if (opts.required.every((field) => read(field).length === 0)) {
			const sent = (field: string) => source(locale, field) !== null;
			const field = opts.required[0]!;
			if (stored.includes(locale) && opts.required.some(sent)) {
				return { missing: { field, locale, message: 'not-removable' } };
			}
			if (optional.some(stored.includes(locale) ? sent : read)) {
				return { missing: { field, locale } };
			}
			continue;
		}

		const entry: Record<string, string | null> = {};

		for (const field of opts.required) {
			const value = read(field);
			if (!value) return { missing: { field, locale } };
			entry[field] = value;
		}

		for (const field of optional) entry[field] = read(field) || null;

		values.set(locale, entry);
	}

	return { values };
}
