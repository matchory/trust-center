import { describe, expect, it } from 'vitest';
import { ADMIN_SECTIONS, isSectionActive, SECTION_GROUPS } from '$lib/admin/sections';

describe('isSectionActive', () => {
	it('activates the section a page belongs to', () => {
		expect(isSectionActive('/admin/requests', '/admin/requests')).toBe(true);
		expect(isSectionActive('/admin/requests', '/admin/requests/9f3a')).toBe(true);
	});

	it('keeps the two settings pages apart', () => {
		expect(isSectionActive('/admin/settings/access', '/admin/settings/access')).toBe(true);
		expect(isSectionActive('/admin/settings/access', '/admin/settings/branding')).toBe(false);
		expect(isSectionActive('/admin/settings/branding', '/admin/settings/branding')).toBe(true);
	});

	it('activates nothing on the dashboard', () => {
		for (const section of ADMIN_SECTIONS) {
			expect(isSectionActive(section.path, '/admin'), section.path).toBe(false);
		}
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

	// A single-entry group with a heading reads as a mistake, and Audit log is
	// its own label already.
	it('gives the audit group no heading', () => {
		expect(SECTION_GROUPS.find((group) => group.key === 'audit')?.label).toBeNull();
	});
});
