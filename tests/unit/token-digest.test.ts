import { describe, expect, it } from 'vitest';
import { digestsMatch, tokenDigest } from '../../src/lib/server/api/token-format';

describe('token digests', () => {
	it('compares digests without leaking length or content', () => {
		const a = tokenDigest('one');
		const b = tokenDigest('two');

		expect(digestsMatch(a, a)).toBe(true);
		expect(digestsMatch(a, b)).toBe(false);
		expect(digestsMatch(a, 'not-a-digest')).toBe(false);
		expect(digestsMatch(a, '')).toBe(false);
		expect(digestsMatch('g' + '0'.repeat(63), 'a'.repeat(64))).toBe(false);
	});
});
