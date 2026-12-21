/**
 * Which switch governs a request: the two agent switches, and SCIM's. `MCP_ENABLED` owns `/mcp`
 * and its resource metadata, `API_ENABLED` owns `/api/v2/**` and its resource
 * metadata, and everything the two share (the OAuth endpoints, the consent
 * screen, the Agents page) answers when either is on. `SCIM_ENABLED` owns
 * `/auth/scim/**`, which is part of sign-in and answers whatever the other two say.
 *
 * Each question is asked twice, of the path as written and of the route the
 * router matched: the router decodes a percent-escape before it matches, so
 * `/%6Dcp` is not an MCP path as written and is the `/mcp` route all the same.
 * A request is refused when either reading names a surface that is off.
 */
export type AgentSurface = 'mcp' | 'api' | 'either' | 'scim';

type Switches = {
	mcp: { enabled: boolean };
	api: { enabled: boolean };
	scim: { enabled: boolean };
};

/**
 * The activity feed and facts answer even while `API_ENABLED` is off: the switch
 * is the content API's. Exact, so nothing else under the prefix is let through.
 */
const CLIENT_ENDPOINTS = new Set(['/api/v2/activity', '/api/v2/facts']);

export function surfaceOfPath(path: string): AgentSurface | null {
	// The per-resource metadata is tested before the generic well-known rule.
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
