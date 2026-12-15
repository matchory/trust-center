import { exportJWK, generateKeyPair } from 'jose';
import { describe, expect, it } from 'vitest';
import { parsePublicJwk } from '../../src/lib/server/service-principals/keys';

async function publicJwk(alg: string, options?: Parameters<typeof generateKeyPair>[1]) {
	const { publicKey } = await generateKeyPair(alg, { extractable: true, ...options });

	return exportJWK(publicKey);
}

describe('parsePublicJwk', () => {
	it('takes an RSA 2048 key as RS256', async () => {
		const jwk = await publicJwk('RS256', { modulusLength: 2048 });
		expect((await parsePublicJwk(JSON.stringify(jwk)))?.alg).toBe('RS256');
	});

	it('takes a P-256 key as ES256 and an Ed25519 key as EdDSA', async () => {
		expect((await parsePublicJwk(JSON.stringify(await publicJwk('ES256'))))?.alg).toBe('ES256');
		expect(
			(await parsePublicJwk(JSON.stringify(await publicJwk('EdDSA', { crv: 'Ed25519' }))))?.alg
		).toBe('EdDSA');
	});

	it('keeps only the public members', async () => {
		const jwk = { ...(await publicJwk('ES256')), kid: 'k1', use: 'sig', extra: 'x' };
		const parsed = (await parsePublicJwk(JSON.stringify(jwk)))!;
		expect(Object.keys(parsed.jwk).sort()).toEqual(['crv', 'kid', 'kty', 'use', 'x', 'y']);
	});

	it('refuses a short RSA key, another curve, a private key, an oct key and bad JSON', async () => {
		// One bit under the floor, made by rewriting a 2048-bit modulus's top byte
		// to 01xxxxxx rather than by generating a weak key: the parser measures
		// the modulus and nothing else, and the boundary is what is under test.
		const jwk = await publicJwk('RS256', { modulusLength: 2048 });
		const n = Buffer.from(jwk.n!, 'base64url');
		n[0] = (n[0]! & 0x3f) | 0x40;
		const short = { ...jwk, n: n.toString('base64url') };
		expect(await parsePublicJwk(JSON.stringify(short))).toBeNull();
		expect(await parsePublicJwk(JSON.stringify(await publicJwk('ES384')))).toBeNull();

		expect(await parsePublicJwk(JSON.stringify({ kty: 'oct', k: 'AAAA' }))).toBeNull();
		expect(await parsePublicJwk('{not json')).toBeNull();
		expect(await parsePublicJwk('[]')).toBeNull();
	});

	it('refuses a key carrying any private member', async () => {
		const jwk = await publicJwk('ES256');
		for (const member of ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k', 'oth']) {
			expect(await parsePublicJwk(JSON.stringify({ ...jwk, [member]: 'AAAA' })), member).toBeNull();
		}
		const { privateKey } = await generateKeyPair('ES256', { extractable: true });
		expect(await parsePublicJwk(JSON.stringify(await exportJWK(privateKey)))).toBeNull();
	});

	// e = 1 makes a signature equal to the padded message, so anyone can forge one.
	it('refuses an RSA key whose public exponent is below 65537', async () => {
		const jwk = await publicJwk('RS256', { modulusLength: 2048 });
		expect(await parsePublicJwk(JSON.stringify({ ...jwk, e: 'AQ' }))).toBeNull();
		expect(await parsePublicJwk(JSON.stringify({ ...jwk, e: 'Aw' }))).toBeNull();
		expect(await parsePublicJwk(JSON.stringify({ ...jwk, e: '' }))).toBeNull();
		expect((await parsePublicJwk(JSON.stringify({ ...jwk, e: 'AQAB' })))?.alg).toBe('RS256');
	});

	// The shape passes; only importing it shows it is no key.
	it('refuses a key that cannot be imported', async () => {
		const ed = await publicJwk('EdDSA', { crv: 'Ed25519' });
		expect(await parsePublicJwk(JSON.stringify({ ...ed, x: 'AAAA' }))).toBeNull();
		const ec = await publicJwk('ES256');
		expect(await parsePublicJwk(JSON.stringify({ ...ec, y: ec.x }))).toBeNull();
	});

	it('refuses an alg member that disagrees, and oversized input', async () => {
		const jwk = await publicJwk('ES256');
		expect(await parsePublicJwk(JSON.stringify({ ...jwk, alg: 'RS256' }))).toBeNull();
		expect((await parsePublicJwk(JSON.stringify({ ...jwk, alg: 'ES256' })))?.alg).toBe('ES256');
		expect(await parsePublicJwk(JSON.stringify({ ...jwk, kid: 'a'.repeat(9000) }))).toBeNull();
	});
});
