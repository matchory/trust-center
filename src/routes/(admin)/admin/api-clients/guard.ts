import { requireAdminRole } from '#lib/server/admin/guard.ts';

/**
 * Admin only: an API client is a standing credential for the API, with the
 * scopes an administrator gave it, so the surface that registers one cannot be
 * open to a role that may not mint an API token either.
 *
 * The pages' own gate rather than the layout's, checked in each load and in
 * each action — a form action runs without the layout's load.
 */
export function requireAdmin(locals: App.Locals): { id: string } {
	return requireAdminRole(locals, 'API clients are restricted to administrators.');
}
