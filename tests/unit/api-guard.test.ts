import { describe, expect, it } from 'vitest';
import { API_HEADERS, bearerToken } from '../../src/lib/server/api/guard';

describe('bearer parsing', () => {
	it('takes the credential from a well-formed header', () => {
		expect(bearerToken('Bearer tc_ABC')).toBe('tc_ABC');
		// The scheme is case-insensitive per RFC 7235; the credential is not.
		expect(bearerToken('bearer tc_ABC')).toBe('tc_ABC');
	});

	it('refuses anything else', () => {
		for (const bad of [
			null,
			'',
			'tc_ABC',
			'Basic dXNlcjpwYXNz',
			'Bearer',
			'Bearer ',
			'Bearer a b',
			'BearerX tc_ABC'
		]) {
			expect(bearerToken(bad), String(bad)).toBeNull();
		}
	});
});

describe('response headers', () => {
	it('never caches', () => {
		// The portal's /api subtree is cacheable by design. An authenticated
		// subtree inheriting that would serve one caller's activity to another
		// through a shared cache (spec §2).
		expect(API_HEADERS['cache-control']).toBe('no-store');
	});
});
