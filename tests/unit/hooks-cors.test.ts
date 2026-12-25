import { describe, expect, it, vi } from 'vitest';
import { applyHandleEnv, fakeEvent, fakeResolve } from '../helpers/hooks';

const SELF = 'https://trust.example.com';
const FOREIGN = 'https://agent-ui.example';

async function handleWith(agentsEnabled: boolean) {
	vi.resetModules();
	applyHandleEnv();
	process.env.MCP_ENABLED = String(agentsEnabled);
	process.env.API_ENABLED = String(agentsEnabled);
	return (await import('../../src/hooks.server')).handle;
}

function request(
	pathname: string,
	routeId: string | null,
	init: { method: string; headers?: Record<string, string>; body?: string }
) {
	const event = fakeEvent(pathname, '', routeId);
	return { ...event, request: new Request(`${SELF}${pathname}`, init) } as typeof event;
}

const preflight = (pathname: string, routeId: string | null, method = 'POST') =>
	request(pathname, routeId, {
		method: 'OPTIONS',
		headers: {
			origin: FOREIGN,
			'access-control-request-method': method,
			'access-control-request-headers': 'authorization, content-type, mcp-protocol-version'
		}
	});

describe('with agents on', () => {
	it.each([
		['/mcp', '/mcp', 'POST'],
		['/api/v2/controls', '/api/v2/[...path]', 'POST'],
		['/api/v2/controls/x', '/api/v2/[...path]', 'PUT'],
		['/api/v2/controls/x', '/api/v2/[...path]', 'DELETE'],
		['/api/v2/openapi.json', '/api/v2/openapi.json', 'GET'],
		['/auth/oauth/token', '/auth/oauth/token', 'POST'],
		['/auth/oauth/revoke', '/auth/oauth/revoke', 'POST'],
		['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server', 'GET'],
		[
			'/.well-known/oauth-protected-resource/mcp',
			'/.well-known/oauth-protected-resource/mcp',
			'GET'
		],
		[
			'/.well-known/oauth-protected-resource/api/v2',
			'/.well-known/oauth-protected-resource/api/v2',
			'GET'
		]
	])('answers a preflight for %s itself', async (path, routeId, method) => {
		const handle = await handleWith(true);
		const resolve = fakeResolve();

		const response = await handle({ event: preflight(path, routeId, method), resolve });

		expect(response.status).toBe(204);
		expect(response.headers.get('access-control-allow-origin')).toBe('*');
		expect(response.headers.get('access-control-allow-methods')).toContain(method);
		const allowed = response.headers.get('access-control-allow-headers')!.split(', ');
		for (const header of [
			'authorization',
			'content-type',
			'if-match',
			'mcp-protocol-version',
			'mcp-session-id',
			'last-event-id'
		]) {
			expect(allowed).toContain(header);
		}
		expect(Number(response.headers.get('access-control-max-age'))).toBeGreaterThan(0);
		expect(response.headers.has('access-control-allow-credentials')).toBe(false);
		expect(resolve).not.toHaveBeenCalled();
	});

	it('lets a browser read the answer to a cross-origin JSON call to /mcp, 401 included', async () => {
		const handle = await handleWith(true);
		const resolve = vi.fn(
			async () => new Response('{}', { status: 401, headers: { 'www-authenticate': 'Bearer' } })
		);

		const response = await handle({
			event: request('/mcp', '/mcp', {
				method: 'POST',
				headers: { origin: FOREIGN, 'content-type': 'application/json' },
				body: '{}'
			}),
			resolve
		});

		expect(resolve).toHaveBeenCalledOnce();
		expect(response.status).toBe(401);
		expect(response.headers.get('access-control-allow-origin')).toBe('*');
		const exposed = response.headers.get('access-control-expose-headers')!.split(', ');
		expect(exposed).toEqual(
			expect.arrayContaining(['www-authenticate', 'mcp-session-id', 'etag', 'location'])
		);
		expect(response.headers.has('access-control-allow-credentials')).toBe(false);
	});

	it.each([
		['the authorization endpoint', '/auth/oauth/authorize', '/auth/oauth/authorize'],
		['the consent page', '/de/admin/oauth/consent', '/(admin)/admin/oauth/consent'],
		['the Agents page', '/de/admin/agents', '/(admin)/admin/agents'],
		['a console page', '/de/admin', '/(admin)/admin'],
		['a portal page', '/de', '/(portal)'],
		['the inbound API', '/api/v1/activity', '/api/v1/activity']
	])('sends no CORS header from %s', async (_name, path, routeId) => {
		const handle = await handleWith(true);
		const resolve = fakeResolve();

		// A redirect to the sign-in is thrown, so it carries no header at all.
		const settled = (event: ReturnType<typeof request>) =>
			Promise.resolve(handle({ event, resolve })).then(
				(response) => response,
				(thrown: { status: number }) => new Response(null, { status: thrown.status })
			);
		const answer = await settled(
			request(path, routeId, { method: 'GET', headers: { origin: FOREIGN } })
		);
		const asked = await settled(preflight(path, routeId));

		const expected = routeId.startsWith('/(admin)/') ? 303 : 200;
		expect(answer.status).toBe(expected);
		expect(asked.status).toBe(expected);
		for (const response of [answer, asked]) {
			expect(response.headers.has('access-control-allow-origin')).toBe(false);
			expect(response.headers.has('access-control-allow-methods')).toBe(false);
		}
	});
});

describe('no-store on the agent surface', () => {
	it.each(['PUT', 'PATCH'])('marks the framework’s %s 405 on /mcp', async (method) => {
		const handle = await handleWith(true);
		const resolve = vi.fn(async () => new Response('not allowed', { status: 405 }));

		const response = await handle({
			event: request('/mcp', '/mcp', {
				method,
				headers: { 'content-type': 'application/json' },
				body: '{}'
			}),
			resolve
		});

		expect(response.status).toBe(405);
		expect(response.headers.get('cache-control')).toBe('no-store');
	});

	it.each([
		['/mcp', '/mcp'],
		['/api/v2/documents', '/api/v2/[...path]']
	])('marks a preflight to %s', async (path, routeId) => {
		const handle = await handleWith(true);

		const response = await handle({ event: preflight(path, routeId), resolve: fakeResolve() });

		expect(response.status).toBe(204);
		expect(response.headers.get('cache-control')).toBe('no-store');
	});
});

describe('with agents off', () => {
	it('a preflight to /mcp is the gate’s 404, with no CORS header', async () => {
		const handle = await handleWith(false);
		const resolve = fakeResolve();

		const response = await handle({ event: preflight('/mcp', '/mcp'), resolve });

		expect(response.status).toBe(404);
		expect(response.headers.has('access-control-allow-origin')).toBe(false);
		expect(resolve).not.toHaveBeenCalled();
	});
});
