import { m } from '$lib/paraglide/messages.js';

export type SectionGroup = 'access' | 'content' | 'integrations' | 'settings' | 'audit';

/**
 * The sidebar's groups, in display order.
 *
 * `label: null` renders no heading: Audit log is the group's only entry and
 * already carries a name, so a heading above it would read as a mistake.
 */
export const SECTION_GROUPS: readonly { key: SectionGroup; label: (() => string) | null }[] = [
	{ key: 'access', label: () => m.admin_nav_group_access() },
	{ key: 'content', label: () => m.admin_nav_group_content() },
	{ key: 'integrations', label: () => m.admin_nav_group_integrations() },
	{ key: 'settings', label: () => m.admin_nav_group_settings() },
	{ key: 'audit', label: null }
];

export interface AdminSection {
	path: string;
	label: () => string;
	/**
	 * The role a section is restricted to. A section without one is open to
	 * every signed-in staff member. The nav hides what the route would refuse,
	 * so an approver is never offered a link that 403s.
	 */
	role?: 'admin' | 'approver';
	/** Which sidebar group the section sits under. One word per entry keeps
	 *  adding a section a one-line change. */
	group: SectionGroup;
}

/** One entry per content type, in the order the admin nav shows them. */
export const ADMIN_SECTIONS: AdminSection[] = [
	{ path: '/admin/requests', label: () => m.nav_requests(), group: 'access' },
	{ path: '/admin/grants', label: () => m.nav_grants(), group: 'access' },
	{ path: '/admin/rules', label: () => m.nav_rules(), group: 'access' },
	{ path: '/admin/groups', label: () => m.nav_groups(), group: 'access' },
	{ path: '/admin/agreements', label: () => m.nav_agreements(), group: 'access' },
	{ path: '/admin/requesters', label: () => m.nav_requesters(), group: 'access' },
	{ path: '/admin/documents', label: () => m.nav_documents(), group: 'content' },
	{ path: '/admin/controls', label: () => m.nav_controls(), group: 'content' },
	{ path: '/admin/certifications', label: () => m.nav_certifications(), group: 'content' },
	{ path: '/admin/subprocessors', label: () => m.nav_subprocessors(), group: 'content' },
	{ path: '/admin/faq', label: () => m.nav_faq(), group: 'content' },
	{ path: '/admin/updates', label: () => m.nav_updates(), group: 'content' },
	// Admin only, for the reason the route's own `load` gives: an endpoint URL
	// is where a prospect's name and address get sent (spec §11).
	{
		path: '/admin/settings/integrations',
		label: () => m.admin_integrations(),
		role: 'admin',
		group: 'integrations'
	},
	// Admin only, for the reason the route's own guard gives: a label is what an
	// access rule keys on (spec §4).
	{ path: '/admin/labels', label: () => m.nav_labels(), role: 'admin', group: 'integrations' },
	{ path: '/admin/facts', label: () => m.nav_facts(), role: 'admin', group: 'integrations' },
	// Admin only, for the reason the route's own guard gives: an `activity:read`
	// token reads a superset of what /admin/audit shows (spec §8.1).
	{ path: '/admin/tokens', label: () => m.nav_tokens(), role: 'admin', group: 'integrations' },
	{ path: '/admin/settings/branding', label: () => m.admin_branding(), group: 'settings' },
	{ path: '/admin/settings/access', label: () => m.admin_access_settings(), group: 'settings' },
	{ path: '/admin/audit', label: () => m.nav_audit(), role: 'admin', group: 'audit' }
];

/**
 * Whether a section owns the page at `pathname`, which the caller has already
 * stripped of its locale prefix.
 *
 * The boundary is a slash, not a string prefix. No two of today's section paths
 * actually collide — `/admin/requests` is not a prefix of `/admin/requesters`,
 * they diverge at the `s` — so this is correct by construction rather than by
 * accident of the current list. Two futures it forecloses: a section added at
 * `/admin/settings` beside `/admin/settings/access` would double-activate under
 * `startsWith`, and a non-section sibling URL such as `/admin/requests-archive`
 * would wrongly activate Requests.
 */
export function isSectionActive(sectionPath: string, pathname: string): boolean {
	return pathname === sectionPath || pathname.startsWith(`${sectionPath}/`);
}
