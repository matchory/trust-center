import { createHash, timingSafeEqual } from 'node:crypto';

export function tokenDigest(presented: string): string {
	return createHash('sha256').update(presented).digest('hex');
}

/**
 * Compares the hex as text: `Buffer.from(x, 'hex')` truncates at a bad character, and
 * `timingSafeEqual` throws on unequal lengths.
 */
export function digestsMatch(a: string, b: string): boolean {
	const x = Buffer.from(a, 'utf8');
	const y = Buffer.from(b, 'utf8');
	return x.length === y.length && timingSafeEqual(x, y);
}
