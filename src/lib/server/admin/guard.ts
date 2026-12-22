import { error } from '@sveltejs/kit';

export function requireAdminRole(locals: App.Locals, message: string): { id: string } {
	if (locals.staff?.role !== 'admin') {
		error(403, message);
	}
	return { id: locals.staff.id };
}
