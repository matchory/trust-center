import BadgeCheck from '@lucide/svelte/icons/badge-check';
import Bot from '@lucide/svelte/icons/bot';
import Building2 from '@lucide/svelte/icons/building-2';
import CalendarClock from '@lucide/svelte/icons/calendar-clock';
import ChartLine from '@lucide/svelte/icons/chart-line';
import CircleQuestionMark from '@lucide/svelte/icons/circle-question-mark';
import Contact from '@lucide/svelte/icons/contact';
import Cpu from '@lucide/svelte/icons/cpu';
import Database from '@lucide/svelte/icons/database';
import FilePen from '@lucide/svelte/icons/file-pen';
import FileText from '@lucide/svelte/icons/file-text';
import Inbox from '@lucide/svelte/icons/inbox';
import KeyRound from '@lucide/svelte/icons/key-round';
import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
import LibraryBig from '@lucide/svelte/icons/library-big';
import ListChecks from '@lucide/svelte/icons/list-checks';
import LockKeyhole from '@lucide/svelte/icons/lock-keyhole';
import LogIn from '@lucide/svelte/icons/log-in';
import MessageSquare from '@lucide/svelte/icons/message-square';
import MessageSquareLock from '@lucide/svelte/icons/message-square-lock';
import Megaphone from '@lucide/svelte/icons/megaphone';
import Palette from '@lucide/svelte/icons/palette';
import Plug from '@lucide/svelte/icons/plug';
import Scale from '@lucide/svelte/icons/scale';
import ScrollText from '@lucide/svelte/icons/scroll-text';
import ShieldCheck from '@lucide/svelte/icons/shield-check';
import Tags from '@lucide/svelte/icons/tags';
import UsersRound from '@lucide/svelte/icons/users-round';
import type { LucideIcon } from '@lucide/svelte';
import type { PagePath } from '#lib/page-path.ts';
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
	path: PagePath;
	label: () => string;
	role?: StaffRole;
	contributor?: true;
	requiresAgents?: true;
	requiresChat?: true;
	group: SectionGroup;
	icon: LucideIcon;
}

export const ADMIN_SECTIONS: AdminSection[] = [
	{ path: '/admin', label: () => m.nav_overview(), group: 'work', icon: LayoutDashboard },
	{
		path: '/admin/attention',
		label: () => m.admin_attention(),
		group: 'work',
		icon: CalendarClock
	},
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
		path: '/admin/settings/channels',
		label: () => m.admin_channels(),
		role: 'admin',
		group: 'data',
		icon: MessageSquare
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
		path: '/admin/chat-account',
		label: () => m.admin_chat_account(),
		requiresChat: true,
		group: 'settings',
		icon: MessageSquareLock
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
