import { requireAdminRole } from '#lib/server/admin/guard.ts';

/**
 * Admin only, not approver: an endpoint URL is where a prospect's name and
 * address get sent, and §6's threat model is the compromised admin. Same gate,
 * same shape as /admin/audit.
 *
 * The pages' own gate rather than the layout's — a layout cannot refuse what
 * only these routes know — and its own module because both route files and
 * every action in them need it.
 */
export function requireAdmin(locals: App.Locals): { id: string } {
	return requireAdminRole(locals, 'Integrations are restricted to administrators.');
}
