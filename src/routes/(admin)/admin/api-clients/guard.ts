import { requireAdminRole } from '#lib/server/admin/guard.ts';

/**
 * Admin only: an API client is a standing credential for the API, with the
 * scopes an administrator gave it, and one with `activity:read`
 * reads more than /admin/audit shows.
 *
 * The pages' own gate rather than the layout's, checked in each load and in
 * each action — a form action runs without the layout's load.
 */
export function requireAdmin(locals: App.Locals): { id: string } {
	return requireAdminRole(locals, 'API clients are restricted to administrators.');
}
