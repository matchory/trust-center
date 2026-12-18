/**
 * The console route families only an admin reaches: the owner's approver
 * boundary (red-team F-03). Requester erasure, the settings, access rules and
 * groups, agreements, labels, facts, tokens, API clients, the audit log and
 * the company report decide who gets what, what requesters sign, or what an
 * operator's records say, and an approver works the queue inside them.
 *
 * Families rather than single route ids, so a page added under one of them is
 * refused to an approver until someone decides otherwise. The hook reads this
 * table for every method before any load or action runs; the nav's `role:
 * 'admin'` entries follow it (`tests/unit/admin-sections.test.ts`). It is the
 * one place to change when roles become configurable.
 *
 * The requester list goes with the erasure page it exists to reach: left
 * open, every row would link an approver to a 403.
 */
export const ADMIN_ONLY_ROUTES: readonly string[] = [
	'/(admin)/admin/requesters',
	'/(admin)/admin/settings',
	'/(admin)/admin/rules',
	'/(admin)/admin/groups',
	'/(admin)/admin/agreements',
	'/(admin)/admin/labels',
	'/(admin)/admin/facts',
	'/(admin)/admin/tokens',
	'/(admin)/admin/api-clients',
	'/(admin)/admin/audit',
	'/(admin)/admin/companies/[domain]/report'
];

/**
 * Whether an approver may reach the route the router matched. True outside
 * the console, as `contributorMayReach` is: this is the console's gate. A
 * family matches itself and what is below it at a segment boundary, so
 * `/(admin)/admin/rules` does not catch a sibling named `rules-archive`.
 */
export function approverMayReach(routeId: string | null): boolean {
	if (routeId === null || !routeId.startsWith('/(admin)/')) return true;
	return !ADMIN_ONLY_ROUTES.some(
		(family) => routeId === family || routeId.startsWith(`${family}/`)
	);
}
