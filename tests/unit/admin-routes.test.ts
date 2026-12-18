import { describe, expect, it } from 'vitest';
import { approverMayReach } from '../../src/lib/server/auth/admin-routes';

describe('approverMayReach', () => {
	// A family is refused below itself too, so a page added there later is an
	// admin's until someone decides otherwise.
	it('refuses a family and every route below it', () => {
		for (const id of [
			'/(admin)/admin/rules',
			'/(admin)/admin/rules/[id=uuid]',
			'/(admin)/admin/rules/some-page-added-later',
			'/(admin)/admin/settings/access'
		]) {
			expect(approverMayReach(id), id).toBe(false);
		}
	});

	// At a segment boundary, so a sibling whose name begins the same way is not
	// caught by accident.
	it('does not refuse a sibling that only shares a prefix', () => {
		expect(approverMayReach('/(admin)/admin/rules-archive')).toBe(true);
		expect(approverMayReach('/(admin)/admin/companies/[domain]')).toBe(true);
	});

	it('is not a gate outside the console', () => {
		expect(approverMayReach('/(portal)/access')).toBe(true);
		expect(approverMayReach(null)).toBe(true);
	});
});
