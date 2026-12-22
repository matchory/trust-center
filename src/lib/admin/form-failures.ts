import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';

type Failure = { field?: string; message?: string } | null | undefined;

/**
 * Why a slug was refused, or null when the slug was not: taken is the same
 * mistake on every form, and the other reason is the page's own (a typed slug
 * that is malformed, or a name that makes none).
 */
export function slugError(form: Failure, otherwise: string): string | null {
	if (form?.field !== 'slug') return null;
	return form.message === 'duplicate' ? m.admin_error_slug_taken() : otherwise;
}

/**
 * Why a text field was refused, in words true of that field, or null when it
 * was not: past its bound, a character the column cannot hold, a stored
 * translation emptied, or (only for a field that must be filled) missing. An optional field told it is required
 * reads as a rule that does not exist.
 */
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
