import { m } from '#lib/paraglide/messages.js';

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
