import type { RouteId } from '$app/types';

/**
 * Stands in for the framework's check, which is off because OAuth clients post forms with no `Origin`.
 * An exempt route must never read a cookie.
 */
const EXEMPT_ROUTES = new Set<string>([
	'/auth/oauth/token',
	'/auth/oauth/revoke',
	'/api/chat/slack',
	'/api/v2/[...path]',
	'/auth/scim/Groups/[id=uuid]'
] satisfies RouteId[]);

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** What a browser sends cross-site without a preflight, `text/ping` from `<a ping>` included. */
const UNPREFLIGHTED_TYPES = new Set([
	'application/x-www-form-urlencoded',
	'multipart/form-data',
	'text/plain',
	'application/x-sveltekit-formdata',
	'text/ping'
]);

/** Takes the matched route, never the path as written, so no other spelling reaches the exemption. */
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
