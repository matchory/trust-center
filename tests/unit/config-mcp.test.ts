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
			rateLimitPerMinute: 120,
			trustedIssuers: [],
			emailDomains: []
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
		).toEqual({
			enabled: true,
			agentSignInMaxAgeDays: 3,
			rateLimitPerMinute: 30,
			trustedIssuers: [],
			emailDomains: []
		});
	});

	it('refuses a sign-in window of zero days', () => {
		expect(() => parseConfig({ ...valid, AGENT_SIGNIN_MAX_AGE_DAYS: '0' }, COMPILED)).toThrow(
			/AGENT_SIGNIN_MAX_AGE_DAYS/
		);
	});

	it('reads issuers and domains, comma or whitespace separated', () => {
		const mcp = parseConfig(
			{
				...valid,
				AGENT_TRUSTED_ISSUERS:
					'https://identity.anthropic.com/issuers/abc, https://identity.anthropic.com/issuers/def',
				AGENT_EMAIL_DOMAINS: 'Matchory.com  example.org'
			},
			COMPILED
		).mcp;

		expect(mcp.trustedIssuers).toEqual([
			'https://identity.anthropic.com/issuers/abc',
			'https://identity.anthropic.com/issuers/def'
		]);
		expect(mcp.emailDomains).toEqual(['matchory.com', 'example.org']);
	});

	it.each([
		'https://identity.anthropic.com/issuers/abc/',
		'http://identity.anthropic.com/issuers/abc',
		'https://identity.anthropic.com.evil.example/issuers/abc',
		'https://identity.anthropic.com/issuers/',
		'https://identity.anthropic.com/issuers/a/b',
		'https://identity.anthropic.com/issuers/abc?x=1',
		'https://identity.anthropic.com/issuers/..',
		'https://identity.anthropic.com/issuers/%2e%2e',
		'https://identity.anthropic.com/issuers/a@b',
		'https://identity.anthropic.com/issuers/a:b'
	])('refuses a non-Claude or malformed issuer: %s', (issuer) => {
		expect(() =>
			parseConfig(
				{ ...valid, AGENT_TRUSTED_ISSUERS: issuer, AGENT_EMAIL_DOMAINS: 'example.com' },
				COMPILED
			)
		).toThrow(/AGENT_TRUSTED_ISSUERS: not a Claude issuer URL/);
	});

	// An issuer vouches for everyone in its Claude organisation; without a
	// domain list nothing narrows that to the operator's own colleagues.
	it('refuses trusted issuers without email domains, naming both', () => {
		const issuers = {
			...valid,
			AGENT_TRUSTED_ISSUERS: 'https://identity.anthropic.com/issuers/abc'
		};
		let message = '';
		try {
			parseConfig(issuers, COMPILED);
		} catch (error) {
			message = (error as Error).message;
		}
		expect(message).toMatch(/AGENT_EMAIL_DOMAINS/);
		expect(message).toMatch(/AGENT_TRUSTED_ISSUERS/);
		expect(
			parseConfig({ ...issuers, AGENT_EMAIL_DOMAINS: 'example.com' }, COMPILED).mcp
		).toMatchObject({
			trustedIssuers: ['https://identity.anthropic.com/issuers/abc'],
			emailDomains: ['example.com']
		});
	});

	it.each(['https://matchory.com', '@matchory.com'])(
		'refuses a domain with a scheme or an @: %s',
		(domain) => {
			expect(() => parseConfig({ ...valid, AGENT_EMAIL_DOMAINS: domain }, COMPILED)).toThrow(
				/AGENT_EMAIL_DOMAINS/
			);
		}
	);
});

describe('API_ENABLED', () => {
	it('is off unless set, and MCP_ENABLED alone does not turn it on', () => {
		expect(parseConfig(valid, COMPILED).api.enabled).toBe(false);
		expect(parseConfig({ ...valid, MCP_ENABLED: 'true' }, COMPILED).api.enabled).toBe(false);
	});

	it('API_ENABLED=true is read', () => {
		const config = parseConfig({ ...valid, API_ENABLED: 'true' }, COMPILED);
		expect(config.api.enabled).toBe(true);
		expect(config.mcp.enabled).toBe(false);
	});
});
