import { describe, expect, it } from 'vitest';
import { bearerToken } from '../../src/lib/server/http/bearer';

describe('bearer parsing', () => {
	it('takes the credential from a well-formed header', () => {
		expect(bearerToken('Bearer tcb_ABC')).toBe('tcb_ABC');
		// The scheme is case-insensitive per RFC 7235; the credential is not.
		expect(bearerToken('bearer tcb_ABC')).toBe('tcb_ABC');
	});

	it('refuses anything else', () => {
		for (const bad of [
			null,
			'',
			'tcb_ABC',
			'Basic dXNlcjpwYXNz',
			'Bearer',
			'Bearer ',
			'Bearer a b',
			'BearerX tcb_ABC'
		]) {
			expect(bearerToken(bad), String(bad)).toBeNull();
		}
	});
});
