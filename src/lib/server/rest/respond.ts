import { getConfig } from '../config/index';
import type { AgentRefusal } from '../http/agent-auth';
import { routeProblem, type Problem } from './problem';

/** Always `no-store`: the portal's `/api` subtree is cacheable. */
export function respond(
	body: string,
	status: number,
	type: string,
	headers: Record<string, string> = {}
): Response {
	return new Response(body, {
		status,
		headers: { 'cache-control': 'no-store', 'content-type': type, ...headers }
	});
}

export const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
	respond(JSON.stringify(body), status, 'application/json', headers);

export const problemResponse = (
	{ status, body }: { status: number; body: Problem },
	headers: Record<string, string> = {}
) => respond(JSON.stringify(body), status, 'application/problem+json', headers);

/** With the content API off, that metadata answers 404, so the challenge leaves it out. */
export function unauthorized(error?: string): Response {
	const { baseUrl, api } = getConfig();
	const challenge = [
		...(error ? [`error="${error}"`] : []),
		...(api.enabled
			? [`resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/api/v2"`]
			: [])
	].join(', ');
	return problemResponse(routeProblem('unauthorized', error), {
		'www-authenticate': challenge ? `Bearer ${challenge}` : 'Bearer'
	});
}

export const insufficientScope = (scope: string) => ({
	'www-authenticate': `Bearer error="insufficient_scope", scope="${scope}"`
});

export function agentRefused(refusal: AgentRefusal): Response {
	if (refusal.refused === 'rate_limited') {
		return problemResponse(routeProblem('rate-limited'), {
			'retry-after': String(refusal.retryAfterSeconds)
		});
	}
	return unauthorized(refusal.refused === 'invalid_token' ? 'invalid_token' : undefined);
}
