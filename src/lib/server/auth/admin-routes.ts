/** Families rather than route ids, so a page added under one is an admin's by default. */
export const ADMIN_ONLY_ROUTES: readonly string[] = [
	'/(admin)/admin/requesters',
	'/(admin)/admin/settings',
	'/(admin)/admin/rules',
	'/(admin)/admin/groups',
	'/(admin)/admin/agreements',
	'/(admin)/admin/labels',
	'/(admin)/admin/facts',
	'/(admin)/admin/api-clients',
	'/(admin)/admin/audit',
	'/(admin)/admin/companies/[domain]/report'
];

export function approverMayReach(routeId: string | null): boolean {
	if (routeId === null || !routeId.startsWith('/(admin)/')) return true;
	return !ADMIN_ONLY_ROUTES.some(
		(family) => routeId === family || routeId.startsWith(`${family}/`)
	);
}
