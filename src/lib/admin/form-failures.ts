import { m } from '#lib/paraglide/messages.js';

type Failure = { field?: string; message?: string } | null | undefined;

export function slugError(form: Failure, otherwise: string): string | null {
	if (form?.field !== 'slug') return null;
	return form.message === 'duplicate' ? m.admin_error_slug_taken() : otherwise;
}
