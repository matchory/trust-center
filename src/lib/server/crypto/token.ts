import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * What is stored of any bearer secret this server hands out (session cookies,
 * magic links, subscription links, OAuth codes and tokens, API and SCIM
 * secrets): its SHA-256 in hex, never the secret. The secrets are 256 random
 * bits, so a plain hash is as strong as a slow one and can be looked up by
 * equality. Every stored digest was written by this function: changing its
 * output ends every session and token at once.
 */
export function tokenDigest(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

/**
 * Constant-time comparison of two strings. Compares their UTF-8 bytes rather
 * than decoding hex or base64 first: `Buffer.from(x, 'hex')` stops silently at
 * the first character that is not hex, so a corrupted stored value would
 * become a throw, and a 500 on every request presenting a token, instead of a
 * failed match. The length check is no leak worth hiding: every operand is a
 * digest or a MAC of fixed length.
 */
export function safeEqual(a: string, b: string): boolean {
	const x = Buffer.from(a, 'utf8');
	const y = Buffer.from(b, 'utf8');
	return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * 256 random bits, base64url, after a prefix that says in a log or a paste
 * which kind of secret it is (`tca_`, `tcb_`, `tcsc_` …).
 */
export function newSecret(prefix = ''): string {
	return prefix + randomBytes(32).toString('base64url');
}
