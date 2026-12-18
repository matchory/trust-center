import { describe, expect, it } from 'vitest';
import {
	ADMIN_SECTIONS,
	isSectionActive,
	SECTION_GROUPS,
	sectionShownTo
} from '../../src/lib/admin/sections';
import { approverMayReach } from '../../src/lib/server/auth/admin-routes';

describe('isSectionActive', () => {
	it('activates the section a page belongs to', () => {
		expect(isSectionActive('/admin/requests', '/admin/requests')).toBe(true);
		expect(isSectionActive('/admin/requests', '/admin/requests/9f3a')).toBe(true);
	});

	it('does not mark the Overview current on a screen below it', () => {
		// Every admin path starts with /admin, so the console's root is the one
		// entry a prefix match gets wrong — in the nav and in the top bar's
		// section segment alike, since both ask this helper.
		expect(isSectionActive('/admin', '/admin')).toBe(true);
		expect(isSectionActive('/admin', '/admin/grants')).toBe(false);
	});

	it('keeps the two settings pages apart', () => {
		expect(isSectionActive('/admin/settings/access', '/admin/settings/access')).toBe(true);
		expect(isSectionActive('/admin/settings/access', '/admin/settings/branding')).toBe(false);
		expect(isSectionActive('/admin/settings/branding', '/admin/settings/branding')).toBe(true);
	});

	// Phase 2 asserted that *nothing* activated here, because `/admin` was a
	// redirect with no entry behind it. Phase 3 gave it the Overview, so the
	// property that replaces it is that exactly one entry activates — which is
	// also what says `/admin` did not become a prefix that lights up its
	// twenty neighbours.
	it('activates the Overview on the dashboard, and nothing else', () => {
		const active = ADMIN_SECTIONS.filter((section) => isSectionActive(section.path, '/admin'));

		expect(active.map((section) => section.path)).toEqual(['/admin']);
	});

	// The caller strips the locale before asking; a prefixed path is not a thing
	// this function is expected to understand, and quietly matching one would
	// hide a caller that forgot.
	it('does not match a locale-prefixed path', () => {
		expect(isSectionActive('/admin/grants', '/de/admin/grants')).toBe(false);
	});

	it('activates exactly one section for every section path', () => {
		for (const section of ADMIN_SECTIONS) {
			const active = ADMIN_SECTIONS.filter((row) => isSectionActive(row.path, section.path));
			expect(active.map((row) => row.path)).toEqual([section.path]);
		}
	});

	// The real section paths cannot distinguish the correct implementation from a
	// plain `startsWith` — no two of them form a prefix pair. So the guard is
	// pinned with paths built to collide, which is the only kind that can fail.
	it.each([
		['/admin/settings', '/admin/settingsx', false],
		['/admin/settings', '/admin/settings-archive', false],
		['/admin/settings', '/admin/settings/x', true],
		['/admin/settings', '/admin/settings', true]
	])('%s against %s is %s', (sectionPath, pathname, expected) => {
		expect(isSectionActive(sectionPath, pathname)).toBe(expected);
	});
});

describe('the groups', () => {
	it('places every section in a declared group', () => {
		const declared = new Set(SECTION_GROUPS.map((group) => group.key));

		for (const section of ADMIN_SECTIONS) {
			expect(declared.has(section.group), `${section.path} is in ${section.group}`).toBe(true);
		}
	});

	it('leaves no group empty', () => {
		for (const group of SECTION_GROUPS) {
			expect(
				ADMIN_SECTIONS.some((section) => section.group === group.key),
				`${group.key} has no sections`
			).toBe(true);
		}
	});
});

describe('the admin sections registry', () => {
	it('seats every section in a declared group', () => {
		const declared = new Set(SECTION_GROUPS.map((group) => group.key));

		for (const section of ADMIN_SECTIONS) {
			expect(declared).toContain(section.group);
		}
	});

	it('gives every section an icon', () => {
		// The nav renders `section.icon` unconditionally, so a section without
		// one is a runtime error on every admin page rather than a missing
		// glyph on one.
		for (const section of ADMIN_SECTIONS) {
			expect(section.icon, section.path).toBeTypeOf('function');
		}
	});

	// Twenty-two: §7.2's twenty-one, which phase 2 seated as twenty because until
	// phase 3 `/admin` only forwarded to Insights, plus "At a glance" (spec
	// 2026-12-02 §7.1). Agents made it twenty-three, and the contributor's
	// Library twenty-four, and API clients twenty-five.
	it('seats twenty-five entries, the Overview, Agents, Library and API clients included', () => {
		expect(ADMIN_SECTIONS).toHaveLength(25);
		expect(ADMIN_SECTIONS[0]?.path).toBe('/admin');
	});

	it('puts Insights in DATA and the audit log last in SETTINGS', () => {
		const insights = ADMIN_SECTIONS.find((section) => section.path === '/admin/insights');
		expect(insights?.group).toBe('data');

		const settings = ADMIN_SECTIONS.filter((section) => section.group === 'settings');
		expect(settings.at(-1)?.path).toBe('/admin/audit');
	});

	it('leaves Insights open to an approver, and the rest of DATA closed', () => {
		// The consequence of seating Insights in DATA: an approver sees the
		// group with one entry in it. The analytics load says why the screen is
		// theirs — an approver working the queue is who benefits most from the
		// funnel.
		const data = ADMIN_SECTIONS.filter((section) => section.group === 'data');
		const open = data.filter((section) => !section.role);

		expect(open.map((section) => section.path)).toEqual(['/admin/insights']);
	});
});

describe('sectionShownTo', () => {
	const shown = (role: 'admin' | 'approver' | 'contributor') =>
		ADMIN_SECTIONS.filter((section) => sectionShownTo(section, role)).map(({ path }) => path);

	// Every other console route answers a contributor 403 (the hook's
	// default deny), so the nav offers them exactly what the allow-list holds.
	it('offers a contributor the Library and Agents, and nothing else', () => {
		expect(shown('contributor')).toEqual(['/admin/library', '/admin/agents']);
	});

	// Admins and approvers have the FAQ editor; a second, read-only entry for
	// the same answers would be a second place to look for one thing.
	it('never offers the Library to an admin or an approver', () => {
		expect(shown('admin')).not.toContain('/admin/library');
		expect(shown('approver')).not.toContain('/admin/library');
		expect(shown('admin')).toContain('/admin/faq');
		expect(shown('approver')).toContain('/admin/faq');
	});

	it('keeps admin-only sections from an approver', () => {
		expect(shown('approver')).not.toContain('/admin/audit');
		expect(shown('admin')).toContain('/admin/audit');
	});

	// The hook's table decides what an approver reaches; the nav offers an
	// approver exactly the sections it lets through, so no link 403s. A
	// section path is its route id without the group.
	it('offers an approver what the hook lets them reach, and nothing it refuses', () => {
		for (const section of ADMIN_SECTIONS.filter(({ role }) => role !== 'contributor')) {
			expect(sectionShownTo(section, 'approver'), section.path).toBe(
				approverMayReach(`/(admin)${section.path}`)
			);
		}
	});
});
