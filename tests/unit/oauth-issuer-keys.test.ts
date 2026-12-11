import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearIssuerKeyCache, issuerKeySet } from '../../src/lib/server/oauth/issuer-keys';
import { OAuthError } from '../../src/lib/server/oauth/errors';

const ISS = 'https://identity.anthropic.com/issuers/abc';
const JWKS_URI = 'https://identity.anthropic.com/issuers/abc/jwks.json';
const KEYS = { keys: [{ kty: 'EC', kid: 'k1', crv: 'P-256', x: 'x', y: 'y' }] };
const now = new Date('2026-12-11T10:00:00Z');
const later = (ms: number) => new Date(now.getTime() + ms);

type Answer = { status: number; body: string };
function harness(answers: Record<string, Answer>, addresses = ['93.184.215.14']) {
	const log: string[] = [];
	return {
		log,
		opts: {
			resolveHost: async () => addresses,
			fetchDocument: async (url: URL) => {
				log.push(url.href);
				const answer = answers[url.href];
				if (!answer) throw new Error('no such document');
				return { status: answer.status, cacheControl: null, body: answer.body };
			}
		}
	};
}

const good = (): Record<string, Answer> => ({
	[`${ISS}/.well-known/openid-configuration`]: {
		status: 200,
		body: JSON.stringify({ issuer: ISS, jwks_uri: JWKS_URI })
	},
	[JWKS_URI]: { status: 200, body: JSON.stringify(KEYS) }
});

async function refusal(promise: Promise<unknown>) {
	const error = await promise.then(
		() => null,
		(e: unknown) => e
	);
	expect(error).toBeInstanceOf(OAuthError);
	expect((error as OAuthError).code).toBe('invalid_grant');
	expect((error as OAuthError).description).toBe('issuer keys could not be fetched');
}

describe('issuerKeySet', () => {
	beforeEach(() => {
		clearIssuerKeyCache();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
	});

	it('fetches discovery, then jwks_uri, and returns the keys', async () => {
		const h = harness(good());
		expect(await issuerKeySet(ISS, { ...h.opts, now })).toEqual(KEYS);
		expect(h.log).toEqual([`${ISS}/.well-known/openid-configuration`, JWKS_URI]);
	});

	it('refuses a discovery document whose issuer differs', async () => {
		const answers = good();
		answers[`${ISS}/.well-known/openid-configuration`] = {
			status: 200,
			body: JSON.stringify({ issuer: `${ISS}/`, jwks_uri: JWKS_URI })
		};
		await refusal(issuerKeySet(ISS, { ...harness(answers).opts, now }));
	});

	it.each([
		['a non-200', { status: 500, body: '{}' }],
		['a 3xx', { status: 302, body: '' }],
		['non-JSON', { status: 200, body: 'nope' }],
		['a jwks without a keys array', { status: 200, body: JSON.stringify({ keys: 'x' }) }]
	])('refuses %s', async (_name, answer) => {
		const answers = good();
		answers[JWKS_URI] = answer;
		await refusal(issuerKeySet(ISS, { ...harness(answers).opts, now }));
		clearIssuerKeyCache();
		const discovery = good();
		discovery[`${ISS}/.well-known/openid-configuration`] = answer;
		await refusal(issuerKeySet(ISS, { ...harness(discovery).opts, now }));
	});

	it('refuses a non-https jwks_uri', async () => {
		const answers = good();
		answers[`${ISS}/.well-known/openid-configuration`] = {
			status: 200,
			body: JSON.stringify({ issuer: ISS, jwks_uri: 'http://identity.anthropic.com/jwks.json' })
		};
		await refusal(issuerKeySet(ISS, { ...harness(answers).opts, now }));
	});

	it('caches for an hour', async () => {
		const h = harness(good());
		await issuerKeySet(ISS, { ...h.opts, now });
		await issuerKeySet(ISS, { ...h.opts, now: later(59 * 60_000) });
		expect(h.log).toHaveLength(2);
		await issuerKeySet(ISS, { ...h.opts, now: later(61 * 60_000) });
		expect(h.log).toHaveLength(4);
	});

	it('forceRefresh refetches at most once a minute', async () => {
		const h = harness(good());
		await issuerKeySet(ISS, { ...h.opts, now });
		await issuerKeySet(ISS, { ...h.opts, now: later(10_000), forceRefresh: true });
		expect(h.log).toHaveLength(2);
		await issuerKeySet(ISS, { ...h.opts, now: later(61_000), forceRefresh: true });
		expect(h.log).toHaveLength(4);
	});

	it('does not refetch within a minute of a failed forced refetch', async () => {
		const answers = good();
		const h = harness(answers);
		await issuerKeySet(ISS, { ...h.opts, now });
		delete answers[JWKS_URI];
		await refusal(issuerKeySet(ISS, { ...h.opts, now: later(61_000), forceRefresh: true }));
		const fetched = h.log.length;
		expect(await issuerKeySet(ISS, { ...h.opts, now: later(70_000), forceRefresh: true })).toEqual(
			KEYS
		);
		expect(h.log).toHaveLength(fetched);
	});

	it('refuses keys older than the TTL and the refresh floor, even inside the window', async () => {
		const answers = good();
		const h = harness(answers);
		await issuerKeySet(ISS, { ...h.opts, now });
		delete answers[JWKS_URI];
		// The issuer stays unreachable: one failed attempt opens the window ...
		await refusal(issuerKeySet(ISS, { ...h.opts, now: later(2 * 3_600_000 - 30_000) }));
		// ... and inside it, two-hour-old keys are refused rather than served.
		await refusal(issuerKeySet(ISS, { ...h.opts, now: later(2 * 3_600_000) }));
	});

	it('shares one fetch between concurrent cold-cache calls', async () => {
		const h = harness(good());
		const results = await Promise.all([
			issuerKeySet(ISS, { ...h.opts, now }),
			issuerKeySet(ISS, { ...h.opts, now }),
			issuerKeySet(ISS, { ...h.opts, now })
		]);
		expect(results.every((keys) => keys === results[0])).toBe(true);
		expect(h.log).toHaveLength(2);
	});

	it('refuses a host that resolves to a private address, before any fetch', async () => {
		const h = harness(good(), ['10.0.0.5']);
		await refusal(issuerKeySet(ISS, { ...h.opts, now }));
		expect(h.log).toEqual([]);
	});
});
