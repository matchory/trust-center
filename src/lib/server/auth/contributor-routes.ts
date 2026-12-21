/**
 * The console routes a contributor reaches: an allow-list, so a route added
 * under `/(admin)/` is refused to them until someone decides otherwise, rather
 * than reachable until someone remembers to refuse it.
 *
 * The theme switch is here because the layout's form posts to it for every
 * staff member; consent because a contributor connects their own agent; the
 * refusal page because it is where the hook sends a refused navigation.
 * `/(admin)/admin` is not: the hook sends a contributor from there to the
 * library, since it is where sign-in returns and they must not land on a 403.
 */
export const CONTRIBUTOR_ROUTE_IDS: ReadonlySet<string> = new Set([
	'/(admin)/admin/library',
	'/(admin)/admin/agents',
	'/(admin)/admin/oauth/consent',
	'/(admin)/admin/theme',
	'/(admin)/admin/refused'
]);

/**
 * Whether a contributor may reach the route the router matched. True for any
 * route outside the console: this is the console's gate and nothing else's,
 * and the hook consults it only for `/(admin)/` ids.
 */
export function contributorMayReach(routeId: string | null): boolean {
	if (routeId === null || !routeId.startsWith('/(admin)/')) return true;
	return CONTRIBUTOR_ROUTE_IDS.has(routeId);
}
