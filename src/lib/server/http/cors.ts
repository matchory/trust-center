import type { RouteId } from '$app/types';

/**
 * Any origin, never credentials: no route here may read a cookie. `/mcp` lists GET and DELETE,
 * which it answers 405, because an MCP client reads a refused preflight as a network failure.
 */
const AGENT_CORS_METHODS: Record<string, string> = {
	'/.well-known/oauth-authorization-server': 'GET',
	'/.well-known/oauth-protected-resource/mcp': 'GET',
	'/.well-known/oauth-protected-resource/api/v2': 'GET',
	'/auth/oauth/token': 'POST',
	'/auth/oauth/revoke': 'POST',
	'/mcp': 'POST, GET, DELETE',
	'/api/v2/[...path]': 'GET, POST, PUT, DELETE',
	'/api/v2/openapi.json': 'GET'
} satisfies Partial<Record<RouteId, string>>;

const ALLOWED_HEADERS = [
	'authorization',
	'content-type',
	'if-match',
	'mcp-protocol-version',
	'mcp-session-id',
	'last-event-id'
].join(', ');

const EXPOSED_HEADERS = ['www-authenticate', 'mcp-session-id', 'etag', 'location'].join(', ');

/** The most Chromium keeps a preflight. */
const MAX_AGE_SECONDS = 7200;

export function agentCorsMethods(routeId: string | null): string | null {
	return (routeId !== null && AGENT_CORS_METHODS[routeId]) || null;
}

/** `no-store` is set here because a preflight skips the hook's default. */
export function agentPreflight(methods: string): Response {
	return new Response(null, {
		status: 204,
		headers: {
			'access-control-allow-origin': '*',
			'access-control-allow-methods': methods,
			'access-control-allow-headers': ALLOWED_HEADERS,
			'access-control-max-age': String(MAX_AGE_SECONDS),
			'cache-control': 'no-store'
		}
	});
}

export function applyAgentCors(headers: Headers): void {
	headers.set('access-control-allow-origin', '*');
	headers.set('access-control-expose-headers', EXPOSED_HEADERS);
}
