import { describe, expect, it } from 'vitest';
import {
	digestsMatch,
	mintToken,
	parseToken,
	tokenDigest
} from '../../src/lib/server/api/token-format';

describe('token format', () => {
	it('mints a token whose lookup and digest describe it', () => {
		const { token, lookup, digest } = mintToken();

		expect(token).toMatch(/^tc_[A-Z2-7]{8}_[A-Z2-7]{52}$/);
		expect(parseToken(token)).toEqual({ lookup });
		expect(tokenDigest(token)).toBe(digest);
	});

	it('mints a different token every time', () => {
		const seen = new Set(Array.from({ length: 50 }, () => mintToken().token));
		expect(seen.size).toBe(50);
	});

	it('refuses anything that is not a well-formed token', () => {
		// Each of these reached `parseToken` in a real deployment's logs at some
		// point in some product's life: a header left as a placeholder, the
		// scheme not stripped, a truncated copy-paste, the wrong alphabet.
		for (const bad of [
			'',
			'tc_',
			'tc__',
			'Bearer tc_AAAAAAAA_' + 'A'.repeat(52),
			'tc_AAAAAAAA',
			'tc_AAAAAAA_' + 'A'.repeat(52), // lookup one char short
			'tc_AAAAAAAA_' + 'A'.repeat(51), // secret one char short
			'tc_aaaaaaaa_' + 'A'.repeat(52), // lowercase is not the alphabet
			'tc_AAAAAA01_' + 'A'.repeat(52), // 0 and 1 are not in base32
			'xx_AAAAAAAA_' + 'A'.repeat(52),
			'tc_AAAAAAAA_' + 'A'.repeat(52) + '_extra'
		]) {
			expect(parseToken(bad), bad).toBeNull();
		}
	});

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
