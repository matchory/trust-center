import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Every stored digest came from this: a different output ends every session and token at once. */
export function tokenDigest(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

/** `Buffer.from(x, 'hex')` truncates at a bad character, so compare the text. */
export function safeEqual(a: string, b: string): boolean {
	const x = Buffer.from(a, 'utf8');
	const y = Buffer.from(b, 'utf8');
	return x.length === y.length && timingSafeEqual(x, y);
}

export function newSecret(prefix = ''): string {
	return prefix + randomBytes(32).toString('base64url');
}
