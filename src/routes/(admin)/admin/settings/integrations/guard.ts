import { requireAdminRole } from '#lib/server/admin/guard.ts';

export function requireAdmin(locals: App.Locals): { id: string } {
	return requireAdminRole(locals, 'Integrations are restricted to administrators.');
}
