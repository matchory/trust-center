/**
 * The cross-site form check, done here because the framework's own is all or
 * nothing: it refuses every form-typed POST whose `Origin` is not the app's,
 * and RFC 6749 makes a client post a form to the token endpoint from a
 * terminal, where there is no `Origin` to send. The framework's check is off
 * (`csrf.trustedOrigins` in vite.config.ts) and this one stands in for it on
 * every route but the three a non-browser client writes to.
 *
 * Those three carry no ambient authority: the token endpoints act only on a
 * code, a refresh token or a token in the body, and the REST API only on a
 * bearer token in the header, none of which a forging page has, and none of
 * them reads a cookie. The REST API needs it most: a terminal's `DELETE` sends
 * no body type and no `Origin`, and an upload is `multipart/form-data`.
 */
const EXEMPT_ROUTES = new Set(['/auth/oauth/token', '/auth/oauth/revoke', '/api/v2/[...path]']);

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * What a browser sends cross-site without a CORS preflight: the three form
 * encodings, the framework's own binary form type, and `text/ping` from
 * `<a ping>`. A request with any other type was preflighted, and this app
 * answers a preflight only on the bearer-only agent routes (`cors.ts`), which
 * read no cookie and so give a forging page nothing to borrow.
 */
const UNPREFLIGHTED_TYPES = new Set([
	'application/x-www-form-urlencoded',
	'multipart/form-data',
	'text/plain',
	'application/x-sveltekit-formdata',
	'text/ping'
]);

/**
 * True for a request that must be refused: a mutating method, a body type a
 * browser sends without asking, and an `Origin` that is absent or is not
 * `selfOrigin`, exactly. The route is the one the router matched, never the
 * path as written, so no spelling of another path reaches the exemption.
 */
export function isCrossSiteFormRequest(input: {
	method: string;
	headers: Headers;
	selfOrigin: string;
	routeId: string | null;
}): boolean {
	if (!MUTATING_METHODS.has(input.method)) return false;
	if (input.routeId !== null && EXEMPT_ROUTES.has(input.routeId)) return false;

	const contentType = input.headers.get('content-type');
	const type = contentType?.split(';', 1)[0]!.trim().toLowerCase() ?? '';
	if (contentType && !UNPREFLIGHTED_TYPES.has(type)) return false;

	return input.headers.get('origin') !== input.selfOrigin;
}
