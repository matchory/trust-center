import { TRANSLATION_MAX } from '#lib/bounds.ts';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';

type Failure = { field?: string; locale?: string; message?: string } | null | undefined;

export function slugError(form: Failure, otherwise: string): string | null {
	if (form?.field !== 'slug') return null;
	return form.message === 'duplicate' ? m.admin_error_slug_taken() : otherwise;
}

export function textError(
	form: Failure,
	field: string,
	opts: { max: number; required: boolean }
): string | null {
	if (form?.field !== field) return null;
	if (form.message === 'too-long')
		return m.admin_error_too_long({ max: opts.max.toLocaleString(getLocale()) });
	if (form.message === 'nul') return m.admin_error_nul();
	if (form.message === 'not-removable') return m.admin_error_not_removable();
	return opts.required ? m.admin_error_required() : m.admin_error_invalid();
}

/** For a required text of one language. */
export const translationError = (form: Failure, field: string, locale: string): string | null =>
	form?.locale === locale ? textError(form, field, { max: TRANSLATION_MAX, required: true }) : null;
