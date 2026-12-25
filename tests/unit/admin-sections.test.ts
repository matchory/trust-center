import { describe, expect, it } from 'vitest';
import {
	ADMIN_SECTIONS,
	isSectionActive,
	SECTION_GROUPS,
	sectionShownTo
} from '../../src/lib/admin/sections';
import { roleReaches } from '../../src/lib/server/auth/console-routes';

describe('isSectionActive', () => {
	it('activates the section a page belongs to', () => {
		expect(isSectionActive('/admin/requests', '/admin/requests')).toBe(true);
		expect(isSectionActive('/admin/requests', '/admin/requests/9f3a')).toBe(true);
	});

	it('does not mark the Overview current on a screen below it', () => {
		expect(isSectionActive('/admin', '/admin')).toBe(true);
		expect(isSectionActive('/admin', '/admin/grants')).toBe(false);
	});

	it('keeps the two settings pages apart', () => {
		expect(isSectionActive('/admin/settings/access', '/admin/settings/access')).toBe(true);
		expect(isSectionActive('/admin/settings/access', '/admin/settings/branding')).toBe(false);
		expect(isSectionActive('/admin/settings/branding', '/admin/settings/branding')).toBe(true);
	});

	it('activates the Overview on the dashboard, and nothing else', () => {
		const active = ADMIN_SECTIONS.filter((section) => isSectionActive(section.path, '/admin'));

		expect(active.map((section) => section.path)).toEqual(['/admin']);
	});

	it('does not match a locale-prefixed path', () => {
		expect(isSectionActive('/admin/grants', '/de/admin/grants')).toBe(false);
	});

	it('activates exactly one section for every section path', () => {
		for (const section of ADMIN_SECTIONS) {
			const active = ADMIN_SECTIONS.filter((row) => isSectionActive(row.path, section.path));
			expect(active.map((row) => row.path)).toEqual([section.path]);
		}
	});

	// No two real section paths are a prefix pair, so these are built to collide.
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
		for (const section of ADMIN_SECTIONS) {
			expect(section.icon, section.path).toBeTypeOf('function');
		}
	});

	it('seats twenty-seven entries, the Overview, Agents, Library, API clients and Sign-in included', () => {
		expect(ADMIN_SECTIONS).toHaveLength(27);
		expect(ADMIN_SECTIONS[0]?.path).toBe('/admin');
	});

	it('puts Insights in DATA and the audit log last in SETTINGS', () => {
		const insights = ADMIN_SECTIONS.find((section) => section.path === '/admin/insights');
		expect(insights?.group).toBe('data');

		const settings = ADMIN_SECTIONS.filter((section) => section.group === 'settings');
		expect(settings.at(-1)?.path).toBe('/admin/audit');
	});

	it('leaves Insights open to an approver, and the rest of DATA closed', () => {
		const data = ADMIN_SECTIONS.filter((section) => section.group === 'data');
		const open = data.filter((section) => !section.role);

		expect(open.map((section) => section.path)).toEqual(['/admin/insights']);
	});
});

describe('sectionShownTo', () => {
	const shown = (role: 'admin' | 'approver' | 'contributor') =>
		ADMIN_SECTIONS.filter((section) => sectionShownTo(section, role)).map(({ path }) => path);

	it('offers a contributor the Library and Agents, and nothing else', () => {
		expect(shown('contributor')).toEqual(['/admin/library', '/admin/agents']);
	});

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

	it('offers each role what the hook lets it reach, and nothing it refuses', () => {
		for (const section of ADMIN_SECTIONS) {
			const route = `/(admin)${section.path}`;
			const contributorOnly = section.role === 'contributor';
			for (const role of ['admin', 'approver', 'contributor'] as const) {
				expect(sectionShownTo(section, role), `${section.path} to ${role}`).toBe(
					roleReaches(role, route) && (!contributorOnly || role === 'contributor')
				);
			}
		}
	});
});
