import { importJWK, type JWK } from 'jose';

export type PrincipalAlg = 'RS256' | 'ES256' | 'EdDSA';

const MAX_LENGTH = 8192;
const MIN_RSA_BITS = 2048;
// e = 1 makes every signature verify against its own message.
const MIN_RSA_EXPONENT = 65537n;

// Refused rather than stripped: a private key pasted here has leaked, and the operator must learn
// so.
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k', 'oth'];

const PUBLIC_MEMBERS = ['kty', 'crv', 'x', 'y', 'n', 'e', 'kid', 'use', 'alg'] as const;

function bitLength(base64url: string): number {
	const bytes = Buffer.from(base64url, 'base64url');
	let start = 0;
	while (start < bytes.length && bytes[start] === 0) start++;
	if (start === bytes.length) return 0;

	return (bytes.length - start - 1) * 8 + (32 - Math.clz32(bytes[start]!));
}

function algFor(jwk: Record<string, unknown>): PrincipalAlg | null {
	if (jwk.kty === 'RSA') {
		if (typeof jwk.n !== 'string' || typeof jwk.e !== 'string') return null;

		if (bitLength(jwk.n) < MIN_RSA_BITS) return null;
		const e = Buffer.from(jwk.e, 'base64url');
		const exponent = e.length === 0 ? 0n : BigInt(`0x${e.toString('hex')}`);

		return exponent >= MIN_RSA_EXPONENT ? 'RS256' : null;
	}
	if (jwk.kty === 'EC') {
		return jwk.crv === 'P-256' && typeof jwk.x === 'string' && typeof jwk.y === 'string'
			? 'ES256'
			: null;
	}
	if (jwk.kty === 'OKP') {
		return jwk.crv === 'Ed25519' && typeof jwk.x === 'string' ? 'EdDSA' : null;
	}

	return null;
}

// Imported once, so a well-shaped key that is no key (a point off the curve) fails at the form.
export async function parsePublicJwk(raw: string): Promise<{ jwk: JWK; alg: PrincipalAlg } | null> {
	if (raw.length > MAX_LENGTH) return null;

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

	const input = parsed as Record<string, unknown>;
	if (PRIVATE_MEMBERS.some((member) => member in input)) return null;

	const alg = algFor(input);
	if (!alg) return null;
	if (input.alg !== undefined && input.alg !== alg) return null;

	const jwk: Record<string, unknown> = {};
	for (const member of PUBLIC_MEMBERS) {
		if (typeof input[member] === 'string') jwk[member] = input[member];
	}

	try {
		await importJWK(jwk as JWK, alg);
	} catch {
		return null;
	}

	return { jwk: jwk as JWK, alg };
}
