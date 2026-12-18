/**
 * CORS for the agent surface, and for nothing else: a client running in a
 * browser on another origin (a web-based MCP client) must be able to find the
 * authorization server, exchange and revoke its tokens, and call `/mcp` and
 * `/api/v2`, reading the answers, the 401's challenge included.
 *
 * Any origin, and never credentials. Every route here authenticates by a
 * bearer token or a code the caller sends itself, or answers anyone; none
 * reads a cookie. So a page on another origin gains nothing by its visitor's
 * session, and `access-control-allow-credentials` is never sent, which also
 * keeps a browser from attaching cookies to a preflighted call. The
 * authorization endpoint and the consent page are not here: they are a
 * person's browser on this origin, signed in by cookie.
 *
 * Keyed on the route the router matched, as the agent gate is, so a spelling
 * of the path cannot reach it and a route added to the surface is added here
 * on purpose. The value is the methods the route serves; `/mcp` lists GET and
 * DELETE, which it answers 405, because an MCP client probes for a stream with
 * GET and reads the 405 as "none", where a refused preflight reads as a
 * network failure.
 *
 * MCP Apps (widgets an MCP client renders in an iframe from this server) will
 * need a rule of their own for the resources they load: this one is for
 * bearer-authenticated calls and says nothing about framing.
 */
const AGENT_CORS_METHODS: Record<string, string> = {
	'/.well-known/oauth-authorization-server': 'GET',
	'/.well-known/oauth-protected-resource/mcp': 'GET',
	'/.well-known/oauth-protected-resource/api/v2': 'GET',
	'/oauth/token': 'POST',
	'/oauth/revoke': 'POST',
	'/mcp': 'POST, GET, DELETE',
	'/api/v2/[...path]': 'GET, POST, PUT, DELETE',
	'/api/v2/openapi.json': 'GET'
};

/**
 * What a client sends beyond the safelisted headers: its token, a JSON body,
 * the version a REST write is made against, and the MCP transport's own (the
 * SDK's client sends the protocol version on discovery too, and the session
 * and resumption headers where it has them).
 */
const ALLOWED_HEADERS = [
	'authorization',
	'content-type',
	'if-match',
	'mcp-protocol-version',
	'mcp-session-id',
	'last-event-id'
].join(', ');

/**
 * The 401's challenge names where to start, a REST read's version is the next
 * write's `If-Match`, and a 202 says where to ask what became of it; a browser
 * hides each unless told.
 */
const EXPOSED_HEADERS = ['www-authenticate', 'mcp-session-id', 'etag', 'location'].join(', ');

/** Two hours, the most Chromium keeps a preflight however long it is told. */
const MAX_AGE_SECONDS = 7200;

/** The methods a cross-origin caller may use on `routeId`, or null for none. */
export function agentCorsMethods(routeId: string | null): string | null {
	return (routeId !== null && AGENT_CORS_METHODS[routeId]) || null;
}

/**
 * The answer to a preflight on an agent route. `no-store` as every answer on
 * the agent surface is (red-team F-24): it is answered before the hook's floor
 * runs. How long a browser keeps the preflight is `access-control-max-age`'s
 * to say, which `cache-control` does not touch.
 */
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

/** Makes an agent route's answer readable from any origin. */
export function applyAgentCors(headers: Headers): void {
	headers.set('access-control-allow-origin', '*');
	headers.set('access-control-expose-headers', EXPOSED_HEADERS);
}
