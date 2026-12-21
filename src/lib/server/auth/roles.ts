export type StaffRole = 'admin' | 'approver' | 'contributor';

/**
 * The one rank table: the operation runner, the MCP server and `lowerRole`
 * all compare through it, so a role added here cannot be ranked differently
 * in two places.
 */
export const ROLE_RANK: Record<StaffRole, number> = { contributor: 0, approver: 1, admin: 2 };

/**
 * The role an agent acts with: the lower of the one its person consented to
 * and the one they hold now. A promotion therefore reaches an existing agent
 * only through a new consent, and a demotion as soon as the person's row has
 * it, which is at their next sign-in (the only writer of `staff_user.role`).
 */
export function lowerRole(a: StaffRole, b: StaffRole): StaffRole {
	return ROLE_RANK[a] <= ROLE_RANK[b] ? a : b;
}

/** A stored role is text: one this build does not know is no role at all. */
export function isStaffRole(value: unknown): value is StaffRole {
	return typeof value === 'string' && Object.hasOwn(ROLE_RANK, value);
}

/**
 * Derives the staff role from IdP group membership. Returning null means the
 * user authenticated successfully but is not authorised to use the admin area.
 * The highest role wins when several groups match: admin, then approver, then
 * contributor. An unconfigured group matches nobody.
 */
export function mapRole(
	groups: readonly string[],
	g: { admin: string; approver?: string; contributor?: string }
): StaffRole | null {
	if (groups.includes(g.admin)) return 'admin';
	if (g.approver !== undefined && groups.includes(g.approver)) return 'approver';
	if (g.contributor !== undefined && groups.includes(g.contributor)) return 'contributor';
	return null;
}

export function extractGroups(claims: Record<string, unknown>, groupsClaim: string): string[] {
	const raw = claims[groupsClaim];

	if (typeof raw === 'string') return [raw];
	if (Array.isArray(raw)) return raw.filter((entry): entry is string => typeof entry === 'string');
	return [];
}
