import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
	exportJWK,
	exportSPKI,
	generateKeyPair,
	SignJWT,
	type CryptoKey,
	type JSONWebKeySet,
	type JWK,
	type JWTPayload
} from 'jose';
import {
	CLAUDE_CLIENT_ID,
	MAX_ASSERTION_LENGTH,
	verifyAssertion,
	type VerifiedAssertion
} from '../../src/lib/server/oauth/assertion';
import { OAuthError } from '../../src/lib/server/oauth/errors';

const ISS = 'https://identity.anthropic.com/issuers/abc';
const BASE = 'https://trust.example.com';
const MCP = `${BASE}/mcp`;
const API = `${BASE}/api/v2`;
const now = new Date('2026-12-11T10:00:00Z');
const nowSec = Math.floor(now.getTime() / 1000);

type Pair = { privateKey: CryptoKey; publicKey: CryptoKey; jwk: JWK };
let es256: Pair;
let rs256: Pair;
let es384: Pair;
let outsider: Pair;

async function pair(alg: string, kid: string): Promise<Pair> {
	const { privateKey, publicKey } = await generateKeyPair(alg, { extractable: true });
	const jwk = { ...(await exportJWK(publicKey)), kid, alg };
	return { privateKey, publicKey, jwk };
}

beforeAll(async () => {
	es256 = await pair('ES256', 'es');
	rs256 = await pair('RS256', 'rs');
	es384 = await pair('ES384', 'es384');
	outsider = await pair('ES256', 'out');
});

const keySet = (): JSONWebKeySet => ({ keys: [es256.jwk, rs256.jwk, es384.jwk] });

function claims(overrides: Record<string, unknown> = {}): JWTPayload {
	const base: Record<string, unknown> = {
		iss: ISS,
		sub: 'opaque-subject',
		aud: BASE,
		client_id: CLAUDE_CLIENT_ID,
		email: 'ada@example.com',
		resource: MCP,
		iat: nowSec,
		exp: nowSec + 300,
		jti: 'jti-1'
	};
	for (const [key, value] of Object.entries(overrides)) {
		if (value === undefined) delete base[key];
		else base[key] = value;
	}
	return base as JWTPayload;
}

async function sign(
	payload: JWTPayload,
	opts: { alg?: string; key?: Pair; header?: Record<string, unknown> } = {}
): Promise<string> {
	const alg = opts.alg ?? 'ES256';
	const key = opts.key ?? (alg === 'RS256' ? rs256 : es256);
	return new SignJWT(payload)
		.setProtectedHeader({ alg, kid: key.jwk.kid, typ: 'oauth-id-jag+jwt', ...opts.header })
		.sign(key.privateKey);
}

const valid = (overrides: Record<string, unknown> = {}, opts?: Parameters<typeof sign>[1]) =>
	sign(claims(overrides), opts);

function input(overrides: Partial<Parameters<typeof verifyAssertion>[1]> = {}) {
	return {
		clientIdUrl: CLAUDE_CLIENT_ID,
		trustedIssuers: [ISS],
		audience: BASE,
		resources: [MCP, API],
		now,
		keys: vi.fn(async () => keySet()),
		...overrides
	};
}

async function refusal(promise: Promise<unknown>): Promise<OAuthError> {
	const error = await promise.then(
		() => null,
		(e: unknown) => e
	);
	expect(error).toBeInstanceOf(OAuthError);
	return error as OAuthError;
}

async function refusedAs(code: string, promise: Promise<unknown>) {
	const error = await refusal(promise);
	expect(error.code).toBe(code);
	return error;
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('verifyAssertion', () => {
	it('accepts ES256 and RS256', async () => {
		for (const alg of ['ES256', 'RS256']) {
			const result: VerifiedAssertion = await verifyAssertion(await valid({}, { alg }), input());
			expect(result).toEqual({
				issuer: ISS,
				jti: 'jti-1',
				expiresAt: new Date((nowSec + 300 + 60) * 1000),
				email: 'ada@example.com',
				subject: 'opaque-subject',
				resource: MCP
			});
		}
	});

	it('refuses an untrusted issuer without fetching keys', async () => {
		for (const iss of [
			'https://identity.anthropic.com/issuers/abd',
			'https://identity.anthropic.com/issuers/abc/'
		]) {
			const opts = input();
			const error = await refusedAs('invalid_grant', verifyAssertion(await valid({ iss }), opts));
			// The same sentence as for a bad signature, so trust cannot be probed.
			expect(error.description).toBe('assertion signature or claims are not valid');
			expect(opts.keys).not.toHaveBeenCalled();
		}
	});

	it('refuses alg none, HS256 signed with the public key bytes, ES384', async () => {
		const none = `${b64({ alg: 'none', typ: 'oauth-id-jag+jwt' })}.${b64(claims())}.`;
		await refusedAs('invalid_grant', verifyAssertion(none, input()));

		const secret = new TextEncoder().encode(await exportSPKI(rs256.publicKey));
		const hs = await new SignJWT(claims())
			.setProtectedHeader({ alg: 'HS256', kid: 'rs', typ: 'oauth-id-jag+jwt' })
			.sign(secret);
		await refusedAs('invalid_grant', verifyAssertion(hs, input()));

		await refusedAs(
			'invalid_grant',
			verifyAssertion(await valid({}, { alg: 'ES384', key: es384 }), input())
		);
	});

	it('refuses a key supplied in the header', async () => {
		const token = await valid({}, { key: outsider, header: { jwk: outsider.jwk } });
		await refusedAs('invalid_grant', verifyAssertion(token, input()));
	});

	it('retries once with forceRefresh on an unknown kid', async () => {
		const keys = vi
			.fn<(issuer: string, opts: { forceRefresh: boolean }) => Promise<JSONWebKeySet>>()
			.mockResolvedValueOnce({ keys: [rs256.jwk] })
			.mockResolvedValueOnce(keySet());
		const result = await verifyAssertion(await valid(), input({ keys }));
		expect(result.email).toBe('ada@example.com');
		expect(keys).toHaveBeenCalledTimes(2);
		expect(keys).toHaveBeenNthCalledWith(1, ISS, { forceRefresh: false });
		expect(keys).toHaveBeenNthCalledWith(2, ISS, { forceRefresh: true });
	});

	it('refuses an unknown kid that a refetch does not find', async () => {
		const keys = vi.fn(async () => ({ keys: [rs256.jwk] }));
		await refusedAs('invalid_grant', verifyAssertion(await valid(), input({ keys })));
		expect(keys).toHaveBeenCalledTimes(2);
	});

	it('refuses wrong typ', async () => {
		const token = await valid({}, { header: { typ: 'JWT' } });
		await refusedAs('invalid_grant', verifyAssertion(token, input()));
	});

	it('refuses an aud naming another server or more than this one', async () => {
		for (const aud of ['https://other.example.com', [BASE, 'https://other.example.com'], []]) {
			const error = await refusedAs(
				'invalid_grant',
				verifyAssertion(await valid({ aud }), input())
			);
			expect(error.description).toBe('assertion audience is not this server');
		}
	});

	it('accepts aud as an array of exactly this server', async () => {
		const result = await verifyAssertion(await valid({ aud: [BASE] }), input());
		expect(result.issuer).toBe(ISS);
	});

	it('refuses a client_id mismatch', async () => {
		const token = await valid({ client_id: 'https://evil.example.com/client' });
		await refusedAs('invalid_grant', verifyAssertion(token, input()));
	});

	it('refuses a missing sub, a missing jti, a missing iat', async () => {
		for (const missing of ['sub', 'jti', 'iat']) {
			const token = await valid({ [missing]: undefined });
			await refusedAs('invalid_grant', verifyAssertion(token, input()));
		}
	});

	it('refuses a non-string client_id, resource or jti', async () => {
		for (const claim of ['client_id', 'resource', 'jti']) {
			const token = await valid({ [claim]: 42 });
			await refusedAs('invalid_grant', verifyAssertion(token, input()));
		}
	});

	it('refuses an expiry 61 s ago and accepts one 59 s ago', async () => {
		const expired = await valid({ iat: nowSec - 600, exp: nowSec - 61 });
		await refusedAs('invalid_grant', verifyAssertion(expired, input()));
		const recent = await valid({ iat: nowSec - 600, exp: nowSec - 59 });
		await expect(verifyAssertion(recent, input())).resolves.toBeTruthy();
	});

	it('refuses an expiry no Date can hold', async () => {
		const token = await valid({ exp: 1e300 });
		await refusedAs('invalid_grant', verifyAssertion(token, input()));
	});

	it('refuses an iat 61 s ahead and accepts one 59 s ahead', async () => {
		const ahead = await valid({ iat: nowSec + 61 });
		const error = await refusedAs('invalid_grant', verifyAssertion(ahead, input()));
		expect(error.description).toBe('assertion was issued in the future');
		const close = await valid({ iat: nowSec + 59 });
		await expect(verifyAssertion(close, input())).resolves.toBeTruthy();
	});

	describe('resource', () => {
		it('is invalid_target for a foreign URL', async () => {
			const token = await valid({ resource: 'https://other.example.com/mcp' });
			await refusedAs('invalid_target', verifyAssertion(token, input()));
		});

		it('is invalid_target for the bare origin', async () => {
			await refusedAs('invalid_target', verifyAssertion(await valid({ resource: BASE }), input()));
			await refusedAs(
				'invalid_target',
				verifyAssertion(await valid({ resource: undefined }), input({ resource: BASE }))
			);
		});

		it('is invalid_target when the request and the assertion differ', async () => {
			const token = await valid({ resource: MCP });
			await refusedAs('invalid_target', verifyAssertion(token, input({ resource: API })));
		});

		it('is invalid_target when neither names one', async () => {
			const token = await valid({ resource: undefined });
			await refusedAs('invalid_target', verifyAssertion(token, input()));
		});

		it("uses the assertion's value when the request omits it", async () => {
			const result = await verifyAssertion(await valid({ resource: API }), input());
			expect(result.resource).toBe(API);
		});

		it("uses the request's value when the assertion omits it", async () => {
			const token = await valid({ resource: undefined });
			const result = await verifyAssertion(token, input({ resource: API }));
			expect(result.resource).toBe(API);
		});
	});

	it('refuses a missing or non-string email', async () => {
		for (const email of [undefined, 42, '']) {
			const token = await valid({ email });
			const error = await refusedAs('invalid_grant', verifyAssertion(token, input()));
			expect(error.description).not.toContain('ada@');
		}
	});

	it('refuses an assertion over the length cap before decoding it', async () => {
		const token = await valid({ pad: 'x'.repeat(MAX_ASSERTION_LENGTH) });
		expect(token.length).toBeGreaterThan(MAX_ASSERTION_LENGTH);
		const opts = input();
		const error = await refusedAs('invalid_grant', verifyAssertion(token, opts));
		expect(error.description).toBe('assertion is too long');
		expect(opts.keys).not.toHaveBeenCalled();
	});

	it('refuses email_verified false, and accepts it true or absent', async () => {
		const error = await refusedAs(
			'access_denied',
			verifyAssertion(await valid({ email_verified: false }), input())
		);
		expect(error.description).toBe('email is not verified');
		for (const emailVerified of [true, undefined]) {
			const result = await verifyAssertion(await valid({ email_verified: emailVerified }), input());
			expect(result.email).toBe('ada@example.com');
		}
	});

	it('garbage is invalid_grant', async () => {
		const header = b64({ alg: 'ES256', kid: 'es', typ: 'oauth-id-jag+jwt' });
		for (const token of ['x', 'a.b.c', `${header}.${b64([])}.sig`]) {
			await refusedAs('invalid_grant', verifyAssertion(token, input()));
		}
	});

	it('wraps a key source that throws something other than OAuthError', async () => {
		const keys = vi.fn(async () => {
			throw new TypeError('boom');
		});
		const error = await refusedAs('invalid_grant', verifyAssertion(await valid(), input({ keys })));
		expect(error.description).not.toContain('boom');
	});

	it('passes an OAuthError from the key source through', async () => {
		const keys = vi.fn(async () => {
			throw new OAuthError('invalid_grant', 'issuer keys could not be fetched');
		});
		const error = await refusedAs('invalid_grant', verifyAssertion(await valid(), input({ keys })));
		expect(error.description).toBe('issuer keys could not be fetched');
	});

	it('never puts a jose message in the description', async () => {
		const token = await valid({ iat: nowSec - 600, exp: nowSec - 61 });
		const error = await refusal(verifyAssertion(token, input()));
		expect(error.description).toBe('assertion signature or claims are not valid');
	});
});
