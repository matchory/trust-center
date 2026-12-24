export type StaffRole = 'admin' | 'approver' | 'contributor';

export const ROLE_RANK: Record<StaffRole, number> = { contributor: 0, approver: 1, admin: 2 };

export function lowerRole(a: StaffRole, b: StaffRole): StaffRole {
	return ROLE_RANK[a] <= ROLE_RANK[b] ? a : b;
}

export function isStaffRole(value: unknown): value is StaffRole {
	return typeof value === 'string' && Object.hasOwn(ROLE_RANK, value);
}

/** The `OIDC_*_GROUP` settings. */
export interface RoleGroups {
	admin: string;
	approver?: string;
	contributor?: string;
}

export function mapRole(groups: readonly string[], g: RoleGroups): StaffRole | null {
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
