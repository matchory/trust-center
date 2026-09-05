import { error } from '@sveltejs/kit';

/**
 * Admin only, not approver: an `activity:read` token reads the whole audit log,
 * which is a superset of what /admin/audit shows — so the surface that mints
 * one cannot be gated more loosely than the surface that reads it.
 *
 * The pages' own gate rather than the layout's, and its own module because both
 * route files and every action in them need it — the same shape
 * /admin/settings/integrations uses, for the same reason.
 */
export function requireAdmin(locals: App.Locals): { id: string } {
	if (locals.staff?.role !== 'admin') {
		error(403, 'API tokens are restricted to administrators.');
	}
	return { id: locals.staff.id };
}
