import { expect, test } from './fixtures';

/**
 * This project's server sets MCP_ENABLED and leaves API_ENABLED unset. Each
 * switch governs its own resource, so `/api/v2` is a 404 here in every
 * spelling, while `/mcp` and the authorization server it needs answer. The
 * router decodes a percent-escape before it matches, so the gate has to refuse
 * `/api/%762/…` too, which only the real router over HTTP can show.
 */
test('with only MCP on, no spelling of the REST API reaches its route', async ({ request }) => {
	for (const [method, path] of [
		['GET', '/api/v2/controls'],
		['GET', '/api/%762/controls'],
		['GET', '/api/v2/openapi.json'],
		['GET', '/.well-known/oauth-protected-resource/api/v2']
	] as const) {
		const response = await request.fetch(path, {
			method,
			headers: { authorization: 'Bearer tca_any' },
			maxRedirects: 0
		});
		expect(response.status(), `${method} ${path}`).toBe(404);
	}
});

test('with only MCP on, /mcp and the authorization server answer', async ({ request }) => {
	const call = await request.post('/mcp', {
		headers: { 'content-type': 'application/json' },
		data: {}
	});
	expect(call.status()).toBe(401);

	const metadata = await request.get('/.well-known/oauth-authorization-server');
	expect(metadata.status()).toBe(200);
});
