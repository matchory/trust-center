import { describe, expect, it } from 'vitest';
import { digestsMatch, tokenDigest } from '../../src/lib/server/api/token-format';

describe('token digests', () => {
	it('compares digests without leaking length or content', () => {
		const a = tokenDigest('one');
		const b = tokenDigest('two');

		expect(digestsMatch(a, a)).toBe(true);
		expect(digestsMatch(a, b)).toBe(false);
		// A stored value that is not a digest at all must not throw — a corrupted
		// row is a failed match, not a 500 on every request.
		expect(digestsMatch(a, 'not-a-digest')).toBe(false);
		expect(digestsMatch(a, '')).toBe(false);
		// Symmetry: invalid `a` must also be a failed match, not a throw. This
		// guards against cases where corrupted stored values are in the first arg.
		expect(digestsMatch('g' + '0'.repeat(63), 'a'.repeat(64))).toBe(false);
	});
});
