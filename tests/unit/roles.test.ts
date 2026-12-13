import { describe, expect, it } from 'vitest';
import { extractGroups, isStaffRole, mapRole, ROLE_RANK } from '../../src/lib/server/auth/roles';
import { lowerRole } from '../../src/lib/server/ops/run';

const GROUPS = {
	admin: 'trust-center-admins',
	approver: 'trust-center-approvers',
	contributor: 'tc-contributors'
};

describe('mapRole', () => {
	it('maps the admin group to admin', () => {
		expect(mapRole(['trust-center-admins'], GROUPS)).toBe('admin');
	});

	it('maps the approver group to approver', () => {
		expect(mapRole(['trust-center-approvers'], GROUPS)).toBe('approver');
	});

	it('maps the contributor group to contributor', () => {
		expect(mapRole(['tc-contributors'], GROUPS)).toBe('contributor');
	});

	it('prefers admin when the user is in both groups', () => {
		expect(mapRole(['trust-center-approvers', 'trust-center-admins'], GROUPS)).toBe('admin');
	});

	it('prefers approver over contributor', () => {
		expect(mapRole(['tc-contributors', 'trust-center-approvers'], GROUPS)).toBe('approver');
	});

	it('prefers admin over both', () => {
		expect(
			mapRole(['tc-contributors', 'trust-center-approvers', 'trust-center-admins'], GROUPS)
		).toBe('admin');
	});

	it('returns null when the user is in no mapped group', () => {
		expect(mapRole(['engineering'], GROUPS)).toBeNull();
	});

	it('returns null for an empty group list', () => {
		expect(mapRole([], GROUPS)).toBeNull();
	});

	it('returns null for the approver group when no approver group is configured', () => {
		expect(mapRole(['trust-center-approvers'], { admin: 'trust-center-admins' })).toBeNull();
	});

	it('ignores the contributor group when it is not configured', () => {
		expect(mapRole(['tc-contributors'], { admin: 'a' })).toBeNull();
	});
});

describe('ROLE_RANK', () => {
	it('ranks contributor lowest', () => {
		expect(ROLE_RANK.contributor).toBeLessThan(ROLE_RANK.approver);
		expect(ROLE_RANK.approver).toBeLessThan(ROLE_RANK.admin);
	});

	it('lets lowerRole pick the contributor', () => {
		expect(lowerRole('approver', 'contributor')).toBe('contributor');
		expect(lowerRole('contributor', 'admin')).toBe('contributor');
	});
});

describe('isStaffRole', () => {
	it('knows the three roles and nothing else', () => {
		expect(['admin', 'approver', 'contributor'].every(isStaffRole)).toBe(true);
		expect(isStaffRole('viewer')).toBe(false);
		expect(isStaffRole('toString')).toBe(false);
		expect(isStaffRole(undefined)).toBe(false);
	});
});

describe('extractGroups', () => {
	it('reads a string array claim', () => {
		expect(extractGroups({ groups: ['a', 'b'] }, 'groups')).toEqual(['a', 'b']);
	});

	it('wraps a single string claim', () => {
		expect(extractGroups({ groups: 'a' }, 'groups')).toEqual(['a']);
	});

	it('honours a custom claim name', () => {
		expect(extractGroups({ roles: ['x'] }, 'roles')).toEqual(['x']);
	});

	it('returns an empty array when the claim is absent', () => {
		expect(extractGroups({}, 'groups')).toEqual([]);
	});

	it('discards non-string entries', () => {
		expect(extractGroups({ groups: ['a', 1, null, 'b'] }, 'groups')).toEqual(['a', 'b']);
	});
});
