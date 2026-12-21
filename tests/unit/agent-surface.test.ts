import { describe, expect, it } from 'vitest';
import {
	agentRefused,
	surfaceOfPath,
	surfaceOfRoute
} from '../../src/lib/server/http/agent-surface';

const on = { enabled: true };
const off = { enabled: false };
const apiOnly = { mcp: off, api: on };
const mcpOnly = { mcp: on, api: off };
const neither = { mcp: off, api: off };

describe('surfaceOfPath', () => {
	it.each([
		['/mcp', 'mcp'],
		['/mcp/x', 'mcp'],
		['/.well-known/oauth-protected-resource/mcp', 'mcp'],
		['/api/v2', 'api'],
		['/api/v2/controls', 'api'],
		['/.well-known/oauth-protected-resource/api/v2', 'api'],
		['/auth/oauth/token', 'either'],
		['/.well-known/oauth-authorization-server', 'either'],
		['/admin/oauth/consent', 'either'],
		['/admin/agents', 'either'],
		['/api/v1/activity', null],
		['/admin/requests', null]
	] as const)('%s is %s', (path, surface) => {
		expect(surfaceOfPath(path)).toBe(surface);
	});
});

describe('surfaceOfRoute', () => {
	it.each([
		['/mcp', 'mcp'],
		['/api/v2/[...path]', 'api'],
		['/api/v2/openapi.json', 'api'],
		['/.well-known/oauth-protected-resource/api/v2', 'api'],
		['/(admin)/admin/agents', 'either'],
		['/(admin)/admin/oauth/consent', 'either'],
		['/auth/oauth/token', 'either'],
		[null, null]
	] as const)('%s is %s', (routeId, surface) => {
		expect(surfaceOfRoute(routeId)).toBe(surface);
	});
});

describe('agentRefused', () => {
	it('answers the API on an API-only deployment, not MCP by escape', () => {
		expect(agentRefused('/api/v2/controls', '/api/v2/[...path]', apiOnly)).toBe(false);
		expect(
			agentRefused(
				'/.well-known/oauth-protected-resource/%6Dcp',
				'/.well-known/oauth-protected-resource/mcp',
				apiOnly
			)
		).toBe(true);
		expect(agentRefused('/admin/agents', '/(admin)/admin/agents', apiOnly)).toBe(false);
	});

	it('answers MCP on an MCP-only deployment, not the API by escape', () => {
		expect(agentRefused('/api/%762/controls', '/api/v2/[...path]', mcpOnly)).toBe(true);
		expect(agentRefused('/mcp', '/mcp', mcpOnly)).toBe(false);
	});

	it('refuses the shared paths with both off', () => {
		expect(agentRefused('/auth/oauth/token', '/auth/oauth/token', neither)).toBe(true);
	});

	it('leaves other paths alone', () => {
		expect(agentRefused('/api/v1/activity', '/api/v1/activity', neither)).toBe(false);
	});
});
