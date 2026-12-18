import {
	BadgeCheck,
	Bot,
	Building2,
	ChartLine,
	CircleQuestionMark,
	Contact,
	Cpu,
	Database,
	FilePen,
	FileText,
	Inbox,
	Key,
	KeyRound,
	LayoutDashboard,
	LibraryBig,
	ListChecks,
	LockKeyhole,
	Megaphone,
	Palette,
	Plug,
	Scale,
	ScrollText,
	ShieldCheck,
	Tags,
	type LucideIcon,
	UsersRound
} from '@lucide/svelte';
import { m } from '#lib/paraglide/messages.js';
import type { StaffRole } from '#lib/server/auth/roles.ts';

export type SectionGroup = 'work' | 'content' | 'data' | 'settings';

/**
 * The sidebar's groups, in display order (spec §7.1).
 *
 * The `audit` group is gone: the audit log is SETTINGS' last entry, which is
 * where A1 puts it, and a one-entry group with no heading was only ever a way
 * of saying that.
 */
export const SECTION_GROUPS: readonly { key: SectionGroup; label: () => string }[] = [
	{ key: 'work', label: () => m.admin_nav_group_work() },
	{ key: 'content', label: () => m.admin_nav_group_content() },
	{ key: 'data', label: () => m.admin_nav_group_data() },
	{ key: 'settings', label: () => m.admin_nav_group_settings() }
];

export interface AdminSection {
	path: string;
	label: () => string;
	/**
	 * The role a section is restricted to. A section without one is open to
	 * every signed-in staff member. The nav hides what the route would refuse,
	 * so an approver is never offered a link that 403s.
	 */
	role?: StaffRole;
	/**
	 * Offered to a contributor as well as to the other roles. A contributor is
	 * offered these and the sections whose `role` is theirs, and no others,
	 * because the hook refuses them every other console route
	 * (`CONTRIBUTOR_ROUTE_IDS`).
	 */
	contributor?: true;
	/**
	 * Shown only on a deployment with agents turned on (`API_ENABLED` or `MCP_ENABLED`): off,
	 * the route answers 404, and the nav hides what the route would refuse.
	 */
	requiresAgents?: true;
	/** Which sidebar group the section sits under. One word per entry keeps
	 *  adding a section a one-line change. */
	group: SectionGroup;
	/**
	 * Chosen here rather than read off the mockups, which are not in the
	 * repository (`REDESIGN-MOCKUPS-MISSING`). The nav renders this
	 * unconditionally, so `tests/unit/admin-sections.test.ts` asserts every
	 * entry has one.
	 */
	icon: LucideIcon;
}

/** One entry per section, in the order the admin nav shows them.
 *
 *  Twenty-five: the twenty-one §7.2 counted, "At a glance", Agents (operations
 *  spec, phase 1a; shown only with MCP_ENABLED or API_ENABLED), and the contributor's Library, then API clients.
 *  Phase 3 seated the Overview with the screen behind it, and `/admin` is that screen rather than a
 *  forward to Insights. `isSectionActive` carries the exact-match branch this entry needs. */
export const ADMIN_SECTIONS: AdminSection[] = [
	{ path: '/admin', label: () => m.nav_overview(), group: 'work', icon: LayoutDashboard },
	{ path: '/admin/requests', label: () => m.nav_requests(), group: 'work', icon: Inbox },
	{ path: '/admin/grants', label: () => m.nav_grants(), group: 'work', icon: KeyRound },
	// Admin only, as the hook's `ADMIN_ONLY_ROUTES` says (red-team F-03): rules
	// and groups decide who gets what, agreements what requesters sign, and the
	// requester pages hold erasure.
	{ path: '/admin/rules', label: () => m.nav_rules(), role: 'admin', group: 'work', icon: Scale },
	{
		path: '/admin/groups',
		label: () => m.nav_groups(),
		role: 'admin',
		group: 'work',
		icon: UsersRound
	},
	{
		path: '/admin/agreements',
		label: () => m.nav_agreements(),
		role: 'admin',
		group: 'work',
		icon: FilePen
	},
	{
		path: '/admin/requesters',
		label: () => m.nav_requesters(),
		role: 'admin',
		group: 'work',
		icon: Contact
	},
	{ path: '/admin/documents', label: () => m.nav_documents(), group: 'content', icon: FileText },
	{ path: '/admin/controls', label: () => m.nav_controls(), group: 'content', icon: ShieldCheck },
	{
		path: '/admin/certifications',
		label: () => m.nav_certifications(),
		group: 'content',
		icon: BadgeCheck
	},
	{ path: '/admin/posture', label: () => m.nav_posture(), group: 'content', icon: ListChecks },
	{
		path: '/admin/subprocessors',
		label: () => m.nav_subprocessors(),
		group: 'content',
		icon: Building2
	},
	{ path: '/admin/faq', label: () => m.nav_faq(), group: 'content', icon: CircleQuestionMark },
	// Contributors only: admins and approvers have the FAQ editor, and a second,
	// read-only entry for the same answers would be a second place to look.
	// The page itself refuses nobody.
	{
		path: '/admin/library',
		label: () => m.nav_library(),
		role: 'contributor',
		group: 'content',
		icon: LibraryBig
	},
	{ path: '/admin/updates', label: () => m.nav_updates(), group: 'content', icon: Megaphone },
	// Admin only, for the reason the route's own `load` gives: an endpoint URL
	// is where a prospect's name and address get sent (spec §11).
	{
		path: '/admin/settings/integrations',
		label: () => m.admin_integrations(),
		role: 'admin',
		group: 'data',
		icon: Plug
	},
	// Admin only, for the reason the route's own guard gives: a label is what an
	// access rule keys on (spec §4).
	{
		path: '/admin/labels',
		label: () => m.nav_labels(),
		role: 'admin',
		group: 'data',
		icon: Tags
	},
	{
		path: '/admin/facts',
		label: () => m.nav_facts(),
		role: 'admin',
		group: 'data',
		icon: Database
	},
	// No `role`, deliberately: the analytics load says an approver working the
	// queue is who benefits most from the funnel, and they already see requester
	// identities there (spec §3). It is the only entry in DATA an approver sees,
	// so the group renders for them with one item in it.
	{ path: '/admin/insights', label: () => m.nav_insights(), group: 'data', icon: ChartLine },
	// Every role: every person connects and disconnects their own agents.
	{
		path: '/admin/agents',
		label: () => m.nav_agents(),
		contributor: true,
		requiresAgents: true,
		group: 'settings',
		icon: Bot
	},
	// Admin only, as the hook's `ADMIN_ONLY_ROUTES` says (red-team F-03).
	{
		path: '/admin/settings/branding',
		label: () => m.admin_branding(),
		role: 'admin',
		group: 'settings',
		icon: Palette
	},
	{
		path: '/admin/settings/access',
		label: () => m.admin_access_settings(),
		role: 'admin',
		group: 'settings',
		icon: LockKeyhole
	},
	// Admin only, for the reason the route's own guard gives: an `activity:read`
	// token reads a superset of what /admin/audit shows (spec §8.1).
	{
		path: '/admin/tokens',
		label: () => m.nav_tokens(),
		role: 'admin',
		group: 'settings',
		icon: Key
	},
	// Admin only, for the reason the tokens page's guard gives: a client is a
	// standing credential for the API, with the scopes an administrator granted.
	// Not `requiresAgents`: with the API off the page still answers, and says so.
	{
		path: '/admin/api-clients',
		label: () => m.nav_api_clients(),
		role: 'admin',
		group: 'settings',
		icon: Cpu
	},
	{
		path: '/admin/audit',
		label: () => m.nav_audit(),
		role: 'admin',
		group: 'settings',
		icon: ScrollText
	}
];

/**
 * Whether the nav offers a section to a role, before `requiresAgents`. A
 * contributor sees only what the hook lets them reach; for the others a `role`
 * restricts a section to that one role, which keeps the contributor's Library
 * from an admin and an approver.
 */
export function sectionShownTo(section: AdminSection, role: StaffRole): boolean {
	if (role === 'contributor') return section.contributor === true || section.role === role;
	return !section.role || section.role === role;
}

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
	// `/admin` is every other section's prefix, so the console's root matches
	// only itself. Without this the Overview reads as the current page on all
	// twenty other screens — and the top bar's section segment says so too,
	// because `AdminTopBar` picks the section with this same helper.
	if (sectionPath === '/admin') return pathname === '/admin';

	return pathname === sectionPath || pathname.startsWith(`${sectionPath}/`);
}
