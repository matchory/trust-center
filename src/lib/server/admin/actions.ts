import { error, fail, redirect } from '@sveltejs/kit';
import type { ActionFailure, RequestEvent } from '@sveltejs/kit';
import type { z } from 'zod';
import { localizePath } from '../../i18n/locale';
import { recordEvent } from '../audit';
import { getConfig } from '../config';
import { getDb } from '../db/instance';
import { pgErrorCode } from '../db/errors';
import { clientIp } from '../http/client-ip';
import type { Db } from '../db';

/**
 * One shape for every admin action failure, so a form narrows on `field` alone.
 * `message` carries a reason the form cannot derive from the field name — an
 * upload rejected for its type or size is the case that needs it.
 */
export type AdminActionFailure = { field: string; locale?: string; message?: string };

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
		const form = await event.request.formData();
		const parsed = opts.schema.safeParse(opts.read(form));

		if (!parsed.success) return invalidFail(parsed.error, opts.fallbackField);

		const data = parsed.data as z.output<S>;
		const db = getDb();

		let found: boolean;
		try {
			found = await opts.update(db, event.params.id, data);
		} catch (cause) {
			// Renaming one row's slug onto another's is the same operator mistake
			// as typing a taken one on a create form, and `fallbackField` already
			// names the field that carries it on every content type.
			return duplicateFail(cause, opts.fallbackField);
		}
		if (!found) error(404, 'Not found');

		await recordEvent(db, {
			action: resolveMetaAction(opts.type, data, opts.isPublished),
			actor: { type: 'staff', id: event.locals.staff!.id },
			subjectType: opts.subjectType ?? opts.type,
			subjectId: event.params.id,
			ip: clientIp(event) ?? undefined,
			meta: opts.meta?.(data) ?? (data as Record<string, unknown>)
		});

		return { saved: true };
	};
}

interface SaveTranslationsOptions {
	type: string;
	subjectType?: string;
	/** Trimmed and required. Order defines which is reported first on failure. */
	required: readonly string[];
	/** Trimmed, and empty means `null` rather than a validation failure. */
	optional?: readonly string[];
	set: (
		db: Db,
		id: string,
		locale: string,
		values: Record<string, string | null>
	) => Promise<unknown>;
	/**
	 * Stamps the record's own `updated_at`, for a type the portal dates. A
	 * translation table has no timestamp of its own, so without this a corrected
	 * German sentence moved neither the home page's "Last updated" nor the row's
	 * date on its list.
	 */
	touch?: (db: Db, id: string) => Promise<unknown>;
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
 * Pure, and separate from the action, so it is testable without a database.
 */
export function readTranslations(
	form: FormData,
	locales: readonly string[],
	opts: { required: readonly string[]; optional?: readonly string[] }
): { values: Map<string, Record<string, string | null>> } | { missing: AdminActionFailure } {
	return pickTranslations(
		(locale, field) => String(form.get(`${field}.${locale}`) ?? '').trim(),
		locales,
		opts
	);
}

/**
 * The rules `readTranslations` applies, over any source of values: the
 * console's form, or an operation's JSON input (operations spec §Operations:
 * `set_translations` keeps today's rules). One implementation, so the console
 * and an agent cannot disagree about what a half-filled locale is.
 */
export function pickTranslations(
	source: (locale: string, field: string) => string,
	locales: readonly string[],
	opts: { required: readonly string[]; optional?: readonly string[] }
): { values: Map<string, Record<string, string | null>> } | { missing: AdminActionFailure } {
	const values = new Map<string, Record<string, string | null>>();

	for (const locale of locales) {
		const read = (field: string): string => source(locale, field);

		if (opts.required.every((field) => read(field).length === 0)) continue;

		const entry: Record<string, string | null> = {};

		for (const field of opts.required) {
			const value = read(field);
			if (!value) return { missing: { field, locale } };
			entry[field] = value;
		}

		for (const field of opts.optional ?? []) entry[field] = read(field) || null;

		values.set(locale, entry);
	}

	return { values };
}

/**
 * The plural counterpart to `saveMetaAction`, for editors whose form submits
 * every locale at once — which is every content type added since Phase 1.
 *
 * A singular counterpart writing one locale per POST used to sit beside this
 * one, and the six Phase 1 editors used it; §20 records why the two shapes
 * coexisted and why this one won. One audit event per save, carrying the
 * locales written, which is the shape the group and agreement editors already
 * record.
 */
export function saveTranslationsAction(opts: SaveTranslationsOptions) {
	return async (event: AdminEvent) => {
		const form = await event.request.formData();
		const read = readTranslations(form, getConfig().locales, opts);

		if ('missing' in read) return fail<AdminActionFailure>(400, read.missing);

		const db = getDb();

		// One upsert per locale, on a different row each — independent, so they go
		// together rather than one round trip at a time.
		try {
			await Promise.all(
				[...read.values].map(([locale, values]) => opts.set(db, event.params.id, locale, values))
			);
		} catch (cause) {
			// A translation references its record, so one for a record that is
			// gone is refused by the foreign key (23503): the same stale tab
			// `saveMetaAction` answers 404 for, and nothing was written.
			if (pgErrorCode(cause) === '23503') error(404, 'Not found');
			throw cause;
		}

		await opts.touch?.(db, event.params.id);

		// Insertion order, which is `getConfig().locales` order — the same list the
		// sequential write recorded.
		const written = [...read.values.keys()];

		await recordEvent(db, {
			action: translationAction(opts.type),
			actor: { type: 'staff', id: event.locals.staff!.id },
			subjectType: opts.subjectType ?? opts.type,
			subjectId: event.params.id,
			ip: clientIp(event) ?? undefined,
			meta: { locales: written }
		});

		return { saved: true };
	};
}

interface RemoveOptions {
	/** Action prefix, e.g. `'answer'` → `answer.deleted`. */
	type: string;
	/** Audit subject type, when it differs from the action prefix (see `SaveMetaOptions`). */
	subjectType?: string;
	/** Deletes the row and says whether one went. */
	remove: (db: Db, id: string) => Promise<boolean>;
	/** Locale-free path of the list the editor returns to. */
	redirectTo: string;
}

/**
 * delete → recordEvent → back to the list, for a content type whose deletion
 * needs nothing read first. The event is written only when a row went: the log
 * is append-only, so a second submit of the same form, or a POST from a stale
 * tab, must not add a deletion that did not happen. Either way the operator
 * lands on the list, where the record is not.
 *
 * Rules and groups do not use this: they read the row before deleting it,
 * because the audit event is where its content survives.
 */
export function removeAction(opts: RemoveOptions) {
	return async (event: AdminEvent) => {
		const db = getDb();

		if (await opts.remove(db, event.params.id)) {
			await recordEvent(db, {
				action: `${opts.type}.deleted`,
				actor: { type: 'staff', id: event.locals.staff!.id },
				subjectType: opts.subjectType ?? opts.type,
				subjectId: event.params.id,
				ip: clientIp(event) ?? undefined
			});
		}

		redirect(303, localizePath(opts.redirectTo, event.locals.locale));
	};
}
