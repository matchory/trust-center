import { error } from '@sveltejs/kit';

/**
 * The admin-only gate, in one place. Three surfaces need it — the audit log,
 * integrations and API clients — and each has its own reason and its own
 * message, but the role test and the narrowing that follows it are the same
 * every time. Three copies of a role test is how one of them comes to be
 * forgotten, and a fourth admin-only surface must not have to rediscover that
 * `locals.staff` is only non-null after the check.
 *
 * The message stays the caller's: refusing with the reason this particular
 * surface is restricted is what makes a 403 answerable.
 */
export function requireAdminRole(locals: App.Locals, message: string): { id: string } {
	if (locals.staff?.role !== 'admin') {
		error(403, message);
	}
	return { id: locals.staff.id };
}
