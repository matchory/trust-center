import { generateKeyPairSync } from 'node:crypto';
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
		expect(parsePublicJwk(JSON.stringify(jwk))?.alg).toBe('RS256');
	});

	it('takes a P-256 key as ES256 and an Ed25519 key as EdDSA', async () => {
		expect(parsePublicJwk(JSON.stringify(await publicJwk('ES256')))?.alg).toBe('ES256');
		expect(parsePublicJwk(JSON.stringify(await publicJwk('EdDSA', { crv: 'Ed25519' })))?.alg).toBe(
			'EdDSA'
		);
	});

	it('keeps only the public members', async () => {
		const jwk = { ...(await publicJwk('ES256')), kid: 'k1', use: 'sig', extra: 'x' };
		const parsed = parsePublicJwk(JSON.stringify(jwk))!;
		expect(Object.keys(parsed.jwk).sort()).toEqual(['crv', 'kid', 'kty', 'use', 'x', 'y']);
	});

	it('refuses a short RSA key, another curve, a private key, an oct key and bad JSON', async () => {
		// jose will not generate a 1024-bit key, so this one comes from node.
		const short = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({
			format: 'jwk'
		});
		expect(parsePublicJwk(JSON.stringify(short))).toBeNull();
		expect(parsePublicJwk(JSON.stringify(await publicJwk('ES384')))).toBeNull();

		const { privateKey } = await generateKeyPair('ES256', { extractable: true });
		expect(parsePublicJwk(JSON.stringify(await exportJWK(privateKey)))).toBeNull();

		expect(parsePublicJwk(JSON.stringify({ kty: 'oct', k: 'AAAA' }))).toBeNull();
		expect(parsePublicJwk('{not json')).toBeNull();
		expect(parsePublicJwk('[]')).toBeNull();
	});

	it('refuses an alg member that disagrees, and oversized input', async () => {
		const jwk = await publicJwk('ES256');
		expect(parsePublicJwk(JSON.stringify({ ...jwk, alg: 'RS256' }))).toBeNull();
		expect(parsePublicJwk(JSON.stringify({ ...jwk, alg: 'ES256' }))?.alg).toBe('ES256');
		expect(parsePublicJwk(JSON.stringify({ ...jwk, kid: 'a'.repeat(9000) }))).toBeNull();
	});
});
