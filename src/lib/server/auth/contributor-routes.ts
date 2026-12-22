// An allow-list, so a new console route is refused by default. The hook redirects from
// `/(admin)/admin`.
export const CONTRIBUTOR_ROUTE_IDS: ReadonlySet<string> = new Set([
	'/(admin)/admin/library',
	'/(admin)/admin/agents',
	'/(admin)/admin/oauth/consent',
	'/(admin)/admin/theme',
	'/(admin)/admin/refused'
]);

export function contributorMayReach(routeId: string | null): boolean {
	if (routeId === null || !routeId.startsWith('/(admin)/')) return true;
	return CONTRIBUTOR_ROUTE_IDS.has(routeId);
}
