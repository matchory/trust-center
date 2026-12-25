import { fail, type ActionFailure } from '@sveltejs/kit';
import type { z } from 'zod';
import { TRANSLATION_MAX } from '../../bounds';
import { pgErrorCode } from '../db/errors';

export type AdminActionFailure = {
	field: string;
	locale?: string;
	message?: string;
	values?: Record<string, string>;
};

export function typedValues(form: FormData): Record<string, string> {
	return Object.fromEntries(
		[...form.entries()].flatMap(([name, value]) =>
			typeof value === 'string' && !name.startsWith('_') ? [[name, value]] : []
		)
	);
}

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
	const issue = error.issues[0];
	const reason = issue?.code === 'custom' ? issue.params?.reason : undefined;
	return fail<AdminActionFailure>(400, {
		field: String(issue?.path[0] ?? fallbackField),
		...(typeof reason === 'string' && { message: reason })
	});
}

export const staleVersionFail = () =>
	fail<AdminActionFailure>(409, { field: 'expectedVersion', message: 'stale' });

/** Action names are permanent: the audit log is append-only. */
export function translationAction(type: string): string {
	return `${type}.translation.updated`;
}

export function resolveMetaAction(type: string, wasLive: boolean, isLive: boolean): string {
	if (wasLive === isLive) return `${type}.updated`;
	return isLive ? `${type}.published` : `${type}.withdrawn`;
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
