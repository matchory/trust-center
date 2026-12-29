import type { EndpointRouteId, PageRouteId, RouteId } from '$app/types';
import { ROLE_RANK, type StaffRole } from './roles';

type ConsoleRoute = Extract<RouteId, `/(admin)/${string}`>;
type ConsoleEndpoint = Exclude<ConsoleRoute & EndpointRouteId, PageRouteId>;

/**
 * The lowest role that reaches each console route, by exact route id. The hook refuses a route with
 * no entry to everyone.
 */
export const CONSOLE_ROUTES: Readonly<Record<ConsoleRoute, StaffRole>> = {
	'/(admin)/admin': 'approver',
	'/(admin)/admin/_states': 'admin',
	'/(admin)/admin/agents': 'contributor',
	'/(admin)/admin/agreements': 'admin',
	'/(admin)/admin/agreements/[id=uuid]': 'admin',
	'/(admin)/admin/agreements/[id=uuid]/versions/[versionId=uuid]': 'admin',
	'/(admin)/admin/agreements/new': 'admin',
	'/(admin)/admin/api-clients': 'admin',
	'/(admin)/admin/api-clients/[id=uuid]': 'admin',
	'/(admin)/admin/api-clients/[id=uuid]/edit': 'admin',
	'/(admin)/admin/api-clients/new': 'admin',
	'/(admin)/admin/attention': 'approver',
	'/(admin)/admin/audit': 'admin',
	'/(admin)/admin/audit/export': 'admin',
	'/(admin)/admin/chat-account': 'approver',
	'/(admin)/admin/certifications': 'approver',
	'/(admin)/admin/certifications/[id=uuid]': 'approver',
	'/(admin)/admin/certifications/new': 'approver',
	'/(admin)/admin/companies/[domain]': 'approver',
	'/(admin)/admin/companies/[domain]/report': 'admin',
	'/(admin)/admin/controls': 'approver',
	'/(admin)/admin/controls/[id=uuid]': 'approver',
	'/(admin)/admin/controls/groups': 'approver',
	'/(admin)/admin/controls/groups/[id=uuid]': 'approver',
	'/(admin)/admin/controls/new': 'approver',
	'/(admin)/admin/documents': 'approver',
	'/(admin)/admin/documents/[id=uuid]': 'approver',
	'/(admin)/admin/documents/[id=uuid]/files/[fileId=uuid]/thumbnail': 'approver',
	'/(admin)/admin/documents/categories': 'approver',
	'/(admin)/admin/documents/categories/[id=uuid]': 'approver',
	'/(admin)/admin/documents/new': 'approver',
	'/(admin)/admin/facts': 'admin',
	'/(admin)/admin/faq': 'approver',
	'/(admin)/admin/faq/[id=uuid]': 'approver',
	'/(admin)/admin/faq/attention': 'approver',
	'/(admin)/admin/faq/categories': 'approver',
	'/(admin)/admin/faq/categories/[id=uuid]': 'approver',
	'/(admin)/admin/faq/import': 'approver',
	'/(admin)/admin/faq/new': 'approver',
	'/(admin)/admin/grants': 'approver',
	'/(admin)/admin/grants/[id=uuid]': 'approver',
	'/(admin)/admin/grants/new': 'approver',
	'/(admin)/admin/grants/new/invitees': 'approver',
	'/(admin)/admin/groups': 'admin',
	'/(admin)/admin/groups/[id=uuid]': 'admin',
	'/(admin)/admin/insights': 'approver',
	'/(admin)/admin/insights/export/[metric]': 'approver',
	'/(admin)/admin/labels': 'admin',
	'/(admin)/admin/labels/[id=uuid]': 'admin',
	'/(admin)/admin/library': 'contributor',
	'/(admin)/admin/oauth/consent': 'contributor',
	'/(admin)/admin/posture': 'approver',
	'/(admin)/admin/posture/[id=uuid]': 'approver',
	'/(admin)/admin/posture/new': 'approver',
	'/(admin)/admin/refused': 'contributor',
	'/(admin)/admin/requesters': 'admin',
	'/(admin)/admin/requesters/[id=uuid]': 'admin',
	'/(admin)/admin/requests': 'approver',
	'/(admin)/admin/requests/[id=uuid]': 'approver',
	'/(admin)/admin/requests/export': 'approver',
	'/(admin)/admin/rules': 'admin',
	'/(admin)/admin/rules/[id=uuid]': 'admin',
	'/(admin)/admin/rules/new': 'admin',
	'/(admin)/admin/settings/access': 'admin',
	'/(admin)/admin/settings/branding': 'admin',
	'/(admin)/admin/settings/channels': 'admin',
	'/(admin)/admin/settings/channels/[id=uuid]': 'admin',
	'/(admin)/admin/settings/integrations': 'admin',
	'/(admin)/admin/settings/integrations/[id=uuid]': 'admin',
	'/(admin)/admin/settings/sign-in': 'admin',
	'/(admin)/admin/subprocessors': 'approver',
	'/(admin)/admin/subprocessors/[id=uuid]': 'approver',
	'/(admin)/admin/subprocessors/logo': 'approver',
	'/(admin)/admin/subprocessors/new': 'approver',
	'/(admin)/admin/theme': 'contributor',
	'/(admin)/admin/updates': 'approver',
	'/(admin)/admin/updates/[id=uuid]': 'approver',
	'/(admin)/admin/updates/new': 'approver'
};

/** The routes with a `+server.ts` and no page: without a session they are refused, not redirected. */
export const CONSOLE_ENDPOINTS: ReadonlySet<string> = new Set(
	Object.keys({
		'/(admin)/admin/audit/export': true,
		'/(admin)/admin/companies/[domain]/report': true,
		'/(admin)/admin/documents/[id=uuid]/files/[fileId=uuid]/thumbnail': true,
		'/(admin)/admin/grants/new/invitees': true,
		'/(admin)/admin/insights/export/[metric]': true,
		'/(admin)/admin/requests/export': true,
		'/(admin)/admin/subprocessors/logo': true,
		'/(admin)/admin/theme': true
	} satisfies Record<ConsoleEndpoint, true>)
);

/** Asked at run time too: the compiler has not seen what is deployed. */
export function isConsoleRoute(routeId: string): routeId is ConsoleRoute {
	return Object.hasOwn(CONSOLE_ROUTES, routeId);
}

export function roleReaches(role: StaffRole, routeId: string): boolean {
	return isConsoleRoute(routeId) && ROLE_RANK[role] >= ROLE_RANK[CONSOLE_ROUTES[routeId]];
}
