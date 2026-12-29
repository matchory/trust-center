import { describe, expect, it } from 'vitest';
import {
	agentRefused,
	surfaceOfPath,
	surfaceOfRoute
} from '../../src/lib/server/http/agent-surface';

const on = { enabled: true };
const off = { enabled: false };
const apiOnly = { mcp: off, api: on, scim: off };
const mcpOnly = { mcp: on, api: off, scim: off };
const neither = { mcp: off, api: off, scim: off };
const scimOnly = { mcp: off, api: off, scim: on };

describe('surfaceOfPath', () => {
	it.each([
		['/mcp', 'mcp'],
		['/mcp/x', 'mcp'],
		['/.well-known/oauth-protected-resource/mcp', 'mcp'],
		['/api/v2', 'api'],
		['/api/v2/controls', 'api'],
		['/.well-known/oauth-protected-resource/api/v2', 'api'],
		['/auth/oauth/token', 'either'],
		['/auth/oauth/authorize', 'either'],
		['/auth/oauth/revoke', null],
		['/auth/oauth/revoke/x', 'either'],
		['/auth/scim', 'scim'],
		['/auth/scim/Users', 'scim'],
		['/auth/sso/login', null],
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
		['/auth/oauth/authorize', 'either'],
		['/auth/oauth/revoke', null],
		['/auth/scim/Users/[id=uuid]', 'scim'],
		['/auth/sso/login', null],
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

	it('lets a secret be revoked with both off', () => {
		expect(agentRefused('/auth/oauth/revoke', '/auth/oauth/revoke', neither)).toBe(false);
	});

	it('answers SCIM by its own switch, whatever the agents’ say', () => {
		expect(agentRefused('/auth/scim/Users', '/auth/scim/Users', scimOnly)).toBe(false);
		expect(agentRefused('/auth/oauth/token', '/auth/oauth/token', scimOnly)).toBe(true);
		expect(
			agentRefused('/auth/%73cim/Users', '/auth/scim/Users', {
				mcp: on,
				api: on,
				scim: off
			})
		).toBe(true);
	});

	it('leaves other paths alone', () => {
		expect(agentRefused('/api/v1/activity', null, neither)).toBe(false);
	});
});
