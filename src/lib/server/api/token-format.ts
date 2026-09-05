import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * RFC 4648 base32, no padding. Twelve lines rather than a dependency, and
 * base32 rather than base64url because `_` is the token's own delimiter and
 * base64url's alphabet contains it — a token would not survive its own parser.
 * The alphabet also has no case ambiguity, which matters for a credential
 * people copy out of a terminal.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(bytes: Buffer): string {
	let bits = 0;
	let value = 0;
	let out = '';

	for (const byte of bytes) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			out += ALPHABET[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];

	return out;
}

/**
 * `tc_<lookup>_<secret>` (spec §3.1). The fixed prefix is what lets a secret
 * scanner recognise a leaked credential in a repository or a log; `lookup` is
 * an identifier carrying no entropy budget, so that verification is one indexed
 * query rather than a scan that hashes every row.
 */
const TOKEN = /^tc_([A-Z2-7]{8})_[A-Z2-7]{52}$/;

export function mintToken(): { token: string; lookup: string } {
	// 5 bytes → exactly 8 base32 characters; 32 bytes → exactly 52.
	const lookup = base32(randomBytes(5));

	return { token: `tc_${lookup}_${base32(randomBytes(32))}`, lookup };
}

export function parseToken(presented: string): { lookup: string } | null {
	const match = TOKEN.exec(presented);
	return match ? { lookup: match[1]! } : null;
}

export function tokenDigest(presented: string): string {
	return createHash('sha256').update(presented).digest('hex');
}

/**
 * Constant-time comparison over two hex digests. Compares the hex *text* rather
 * than decoding it: `Buffer.from(x, 'hex')` truncates silently at the first
 * non-hex character, so decoding first would make a corrupted or invalid row a
 * throw — a 500 on every request that presents a token — instead of a failed
 * match. utf8 encoding cannot fail, so this cannot. The length check is not a
 * timing leak worth caring about: both operands are SHA-256 hex in every real
 * call.
 */
export function digestsMatch(a: string, b: string): boolean {
	const x = Buffer.from(a, 'utf8');
	const y = Buffer.from(b, 'utf8');
	return x.length === y.length && timingSafeEqual(x, y);
}
