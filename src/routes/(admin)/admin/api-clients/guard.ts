import { requireAdminRole } from '#lib/server/admin/guard.ts';

export function requireAdmin(locals: App.Locals): { id: string } {
	return requireAdminRole(locals, 'API clients are restricted to administrators.');
}
