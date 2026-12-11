import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/lib/server/config/parse';

const COMPILED = ['de', 'en'] as const;

const valid = {
	DATABASE_URL: 'postgres://tc:tc@localhost:5432/tc',
	BASE_URL: 'https://trust.example.com',
	LOCALES: 'de,en',
	DEFAULT_LOCALE: 'de',
	OIDC_ISSUER: 'https://idp.example.com',
	OIDC_CLIENT_ID: 'trust-center',
	OIDC_CLIENT_SECRET: 'secret',
	OIDC_ADMIN_GROUP: 'trust-center-admins'
};

// Agents are off unless an operator turns them on (spec §Identity and OAuth):
// a self-hoster who never connects one carries none of the OAuth surface.
describe('MCP settings', () => {
	it('defaults: mcp is off, sign-in window 7 days, 120/min', () => {
		expect(parseConfig(valid, COMPILED).mcp).toEqual({
			enabled: false,
			agentSignInMaxAgeDays: 7,
			rateLimitPerMinute: 120
		});
	});

	it('MCP_ENABLED=true and AGENT_SIGNIN_MAX_AGE_DAYS=3 are read', () => {
		expect(
			parseConfig(
				{
					...valid,
					MCP_ENABLED: 'true',
					AGENT_SIGNIN_MAX_AGE_DAYS: '3',
					MCP_RATE_LIMIT_PER_MINUTE: '30'
				},
				COMPILED
			).mcp
		).toEqual({ enabled: true, agentSignInMaxAgeDays: 3, rateLimitPerMinute: 30 });
	});

	it('refuses a sign-in window of zero days', () => {
		expect(() => parseConfig({ ...valid, AGENT_SIGNIN_MAX_AGE_DAYS: '0' }, COMPILED)).toThrow(
			/AGENT_SIGNIN_MAX_AGE_DAYS/
		);
	});
});
