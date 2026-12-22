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
	KeyRound,
	LayoutDashboard,
	LibraryBig,
	ListChecks,
	LockKeyhole,
	LogIn,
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

export const SECTION_GROUPS: readonly { key: SectionGroup; label: () => string }[] = [
	{ key: 'work', label: () => m.admin_nav_group_work() },
	{ key: 'content', label: () => m.admin_nav_group_content() },
	{ key: 'data', label: () => m.admin_nav_group_data() },
	{ key: 'settings', label: () => m.admin_nav_group_settings() }
];

export interface AdminSection {
	path: string;
	label: () => string;
	role?: StaffRole;
	/** The hook refuses a contributor every other console route (`CONTRIBUTOR_ROUTE_IDS`). */
	contributor?: true;
	requiresAgents?: true;
	group: SectionGroup;
	icon: LucideIcon;
}

export const ADMIN_SECTIONS: AdminSection[] = [
	{ path: '/admin', label: () => m.nav_overview(), group: 'work', icon: LayoutDashboard },
	{ path: '/admin/requests', label: () => m.nav_requests(), group: 'work', icon: Inbox },
	{ path: '/admin/grants', label: () => m.nav_grants(), group: 'work', icon: KeyRound },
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
	{
		path: '/admin/library',
		label: () => m.nav_library(),
		role: 'contributor',
		group: 'content',
		icon: LibraryBig
	},
	{ path: '/admin/updates', label: () => m.nav_updates(), group: 'content', icon: Megaphone },
	{
		path: '/admin/settings/integrations',
		label: () => m.admin_integrations(),
		role: 'admin',
		group: 'data',
		icon: Plug
	},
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
	{ path: '/admin/insights', label: () => m.nav_insights(), group: 'data', icon: ChartLine },
	{
		path: '/admin/agents',
		label: () => m.nav_agents(),
		contributor: true,
		requiresAgents: true,
		group: 'settings',
		icon: Bot
	},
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
	{
		path: '/admin/settings/sign-in',
		label: () => m.admin_sign_in_settings(),
		role: 'admin',
		group: 'settings',
		icon: LogIn
	},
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

export function sectionShownTo(section: AdminSection, role: StaffRole): boolean {
	if (role === 'contributor') return section.contributor === true || section.role === role;
	return !section.role || section.role === role;
}

export function isSectionActive(sectionPath: string, pathname: string): boolean {
	if (sectionPath === '/admin') return pathname === '/admin';

	return pathname === sectionPath || pathname.startsWith(`${sectionPath}/`);
}
