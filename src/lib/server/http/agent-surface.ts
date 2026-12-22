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

/** Answer even while `API_ENABLED` is off. */
const CLIENT_ENDPOINTS = new Set(['/api/v2/activity', '/api/v2/facts']);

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

export function surfaceOfRoute(routeId: string | null): AgentSurface | null {
	if (routeId === null) return null;
	if (routeId === '/.well-known/oauth-protected-resource/mcp') return 'mcp';
	if (routeId === '/.well-known/oauth-protected-resource/api/v2') return 'api';
	if (routeId === '/mcp') return 'mcp';
	if (CLIENT_ENDPOINTS.has(routeId)) return null;
	if (routeId.startsWith('/auth/scim/')) return 'scim';
	if (routeId === '/api/v2' || routeId.startsWith('/api/v2/')) return 'api';
	if (
		routeId.startsWith('/auth/oauth/') ||
		routeId.startsWith('/.well-known/oauth-') ||
		routeId.startsWith('/(admin)/admin/oauth/') ||
		routeId.startsWith('/(admin)/admin/agents')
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

export function agentRefused(path: string, routeId: string | null, config: Switches): boolean {
	return [surfaceOfPath(path), surfaceOfRoute(routeId)].some(
		(surface) => surface !== null && !surfaceOpen(surface, config)
	);
}
