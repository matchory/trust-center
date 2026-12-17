import { importJWK, type JWK } from 'jose';

export type PrincipalAlg = 'RS256' | 'ES256' | 'EdDSA';

// A pasted key is a few hundred characters; an RSA-4096 one is under a
// thousand. The cap bounds what a form field can make the server parse and
// store, not what a legitimate key needs.
const MAX_LENGTH = 8192;
const MIN_RSA_BITS = 2048;
// A smaller public exponent is refused: e = 1 makes every signature verify
// against its own message, and 65537 is what every key generator writes.
const MIN_RSA_EXPONENT = 65537n;

// Any of these means the operator pasted a private key. Refused outright
// rather than stripped: a private key that reached this form has already left
// the place it was meant to stay in, and silently keeping the public half
// would hide that from them.
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k', 'oth'];

// What is stored: the members verification reads, and the labels an operator
// may have put on the key. Nothing else from the pasted object.
const PUBLIC_MEMBERS = ['kty', 'crv', 'x', 'y', 'n', 'e', 'kid', 'use', 'alg'] as const;

/** The bit length of a base64url big-endian integer, leading zero bytes aside. */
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

/**
 * The public key a principal authenticates with, or `null` for anything this
 * server will not verify an assertion against. The algorithm follows the key
 * type, so a credential cannot name a weaker one than its key allows (the
 * assertion verifier pins it from the stored `alg`). The stored members are
 * imported once here, so a key whose shape passes but which is no key (a
 * point off the curve, an Ed25519 `x` of the wrong length) is refused at the
 * form rather than failing every assertion later.
 */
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
