import { createHash, timingSafeEqual } from 'node:crypto';

/** What is stored of any credential: a SHA-256, hex, never the credential. */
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
