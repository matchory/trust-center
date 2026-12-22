import { requireAdminRole } from '#lib/server/admin/guard.ts';

// Call it in every load and action: a form action runs without the layout's load.
export function requireAdmin(locals: App.Locals): { id: string } {
	return requireAdminRole(locals, 'API clients are restricted to administrators.');
}
