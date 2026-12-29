import type { RouteId } from '$app/types';
import type { RoutePrefix } from '#lib/route-prefix.ts';

/**
 * Asked of the path as written and of the matched route: the router decodes escapes, so `/%6Dcp`
 * is the `/mcp` route.
 */
export type AgentSurface = 'mcp' | 'api' | 'either' | 'scim';

type Switches = {
	mcp: { enabled: boolean };
	api: { enabled: boolean };
	scim: { enabled: boolean };
};

/** Answer whatever the switches say, as does what ends the secret that opens them. */
const CLIENT_ENDPOINTS = new Set<string>([
	'/api/v2/activity',
	'/api/v2/facts',
	'/auth/oauth/revoke'
] satisfies RouteId[]);

export function surfaceOfPath(path: string): AgentSurface | null {
	if (path === '/.well-known/oauth-protected-resource/mcp') return 'mcp';
	if (path === '/.well-known/oauth-protected-resource/api/v2') return 'api';
	if (path === '/mcp' || path.startsWith('/mcp/')) return 'mcp';
	if (CLIENT_ENDPOINTS.has(path)) return null;
	if (path === '/auth/scim' || path.startsWith('/auth/scim/')) return 'scim';
	if (path === '/api/v2' || path.startsWith('/api/v2/')) return 'api';
	if (
		path === '/auth/oauth' ||
		path.startsWith('/auth/oauth/') ||
		path.startsWith('/.well-known/oauth-') ||
		path.startsWith('/admin/oauth/') ||
		path.startsWith('/admin/agents')
	) {
		return 'either';
	}
	return null;
}

export function surfaceOfRoute(routeId: RouteId | null): AgentSurface | null {
	if (routeId === null) return null;
	if (routeId === '/.well-known/oauth-protected-resource/mcp') return 'mcp';
	if (routeId === '/.well-known/oauth-protected-resource/api/v2') return 'api';
	if (routeId === '/mcp') return 'mcp';
	if (CLIENT_ENDPOINTS.has(routeId)) return null;
	if (routeId.startsWith('/auth/scim/' satisfies RoutePrefix)) return 'scim';
	if (routeId.startsWith('/api/v2/' satisfies RoutePrefix)) return 'api';
	if (
		routeId.startsWith('/auth/oauth/' satisfies RoutePrefix) ||
		routeId.startsWith('/.well-known/oauth-' satisfies RoutePrefix) ||
		routeId.startsWith('/(admin)/admin/oauth/' satisfies RoutePrefix) ||
		routeId.startsWith('/(admin)/admin/agents' satisfies RoutePrefix)
	) {
		return 'either';
	}
	return null;
}

export function surfaceOpen(surface: AgentSurface, config: Switches): boolean {
	if (surface === 'mcp') return config.mcp.enabled;
	if (surface === 'api') return config.api.enabled;
	if (surface === 'scim') return config.scim.enabled;
	return config.mcp.enabled || config.api.enabled;
}

export function agentRefused(path: string, routeId: RouteId | null, config: Switches): boolean {
	return [surfaceOfPath(path), surfaceOfRoute(routeId)].some(
		(surface) => surface !== null && !surfaceOpen(surface, config)
	);
}
