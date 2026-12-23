import { describe, expect, it } from 'vitest';
import { newSecret, safeEqual, tokenDigest } from '../../src/lib/server/crypto/token';

describe('token digests', () => {
	// FIPS 180-2's own vectors.
	it('is the SHA-256, in lowercase hex, that every stored digest was written as', () => {
		expect(tokenDigest('abc')).toBe(
			'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
		);
		expect(tokenDigest('')).toBe(
			'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
		);
	});

	it('compares digests without leaking length or content', () => {
		const a = tokenDigest('one');
		const b = tokenDigest('two');

		expect(safeEqual(a, a)).toBe(true);
		expect(safeEqual(a, b)).toBe(false);
		expect(safeEqual(a, 'not-a-digest')).toBe(false);
		expect(safeEqual(a, '')).toBe(false);
		expect(safeEqual('g' + '0'.repeat(63), 'a'.repeat(64))).toBe(false);
	});

	it('mints 256 random bits in base64url after the prefix', () => {
		expect(newSecret()).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(newSecret('tcb_')).toMatch(/^tcb_[A-Za-z0-9_-]{43}$/);
		expect(newSecret()).not.toBe(newSecret());
	});
});
