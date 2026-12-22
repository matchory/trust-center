import { error, fail } from '@sveltejs/kit';
import type { ActionFailure, RequestEvent } from '@sveltejs/kit';
import type { z } from 'zod';
import { TRANSLATION_MAX } from '../../bounds';
import { recordEvent } from '../audit';
import { getConfig } from '../config';
import { getDb } from '../db/instance';
import { pgErrorCode } from '../db/errors';
import { readForm } from '../http/read-form';
import { clientIp } from '../http/client-ip';
import type { Db } from '../db';

export type AdminActionFailure = { field: string; locale?: string; message?: string };

export function uniqueViolationField(cause: unknown, field: string): AdminActionFailure | null {
	return pgErrorCode(cause) === '23505' ? { field, message: 'duplicate' } : null;
}

export function duplicateFail(cause: unknown, field: string): ActionFailure<AdminActionFailure> {
	const duplicate = uniqueViolationField(cause, field);
	if (!duplicate) throw cause;
	return fail<AdminActionFailure>(409, duplicate);
}

export function invalidFail(
	error: z.ZodError,
	fallbackField: string
): ActionFailure<AdminActionFailure> {
	return fail<AdminActionFailure>(400, {
		field: String(error.issues[0]?.path[0] ?? fallbackField)
	});
}

/** Action names are permanent: the audit log is append-only. */
export function translationAction(type: string): string {
	return `${type}.translation.updated`;
}

export function resolveMetaAction<T>(
	type: string,
	data: T,
	isPublished: ((data: T) => boolean) | undefined
): string {
	return isPublished?.(data) ? `${type}.published` : `${type}.updated`;
}

type AdminEvent = Pick<RequestEvent, 'request' | 'locals' | 'getClientAddress'> & {
	params: { id: string };
};

interface SaveMetaOptions<S extends z.ZodType> {
	type: string;
	subjectType?: string;
	schema: S;
	read: (form: FormData) => Record<string, unknown>;
	/** Answers whether the record exists, so a stale tab adds no event to the append-only log. */
	update: (db: Db, id: string, data: z.output<S>) => Promise<boolean>;
	isPublished?: (data: z.output<S>) => boolean;
	meta?: (data: z.output<S>) => Record<string, unknown>;
	fallbackField: string;
}

export function saveMetaAction<S extends z.ZodType>(opts: SaveMetaOptions<S>) {
	return async (event: AdminEvent) => {
		const form = await readForm(event.request);
		const parsed = opts.schema.safeParse(opts.read(form));

		if (!parsed.success) return invalidFail(parsed.error, opts.fallbackField);

		const data = parsed.data as z.output<S>;
		const db = getDb();

		let found: boolean;
		try {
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
			return duplicateFail(cause, opts.fallbackField);
		}
		if (!found) error(404, 'Not found');

		return { saved: true };
	};
}

interface SaveTranslationsOptions {
	type: string;
	subjectType?: string;
	required: readonly string[];
	optional?: readonly string[];
	set: (
		db: Db,
		id: string,
		locale: string,
		values: Record<string, string | null>
	) => Promise<unknown>;
	/** Stamps the record's `updated_at`: a translation table has no timestamp of its own. */
	touch?: (db: Db, id: string) => Promise<unknown>;
}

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

/** Refuses a `stored` locale sent empty: skipping it would answer "saved" with nothing changed. */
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

export function saveTranslationsAction(opts: SaveTranslationsOptions) {
	return async (event: AdminEvent) => {
		const form = await readForm(event.request);
		const read = readTranslations(form, getConfig().locales, opts);

		if ('missing' in read) return fail<AdminActionFailure>(400, read.missing);

		const db = getDb();

		try {
			await Promise.all(
				[...read.values].map(([locale, values]) => opts.set(db, event.params.id, locale, values))
			);
		} catch (cause) {
			// The record is gone, so the translation's foreign key refuses the write.
			if (pgErrorCode(cause) === '23503') error(404, 'Not found');
			throw cause;
		}

		await opts.touch?.(db, event.params.id);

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
