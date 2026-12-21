import { describe, expect, it } from 'vitest';
import { safeReturnPath } from '../../src/lib/server/auth/return-to';

// Sign-in can send a person back to where they were (operations spec §Identity
// and OAuth: "authorize … sends the person through the existing OIDC sign-in
// and back"). A return path a stranger can put in a link must never leave the
// console: an open redirect after a successful sign-in is a phishing tool.
describe('safeReturnPath', () => {
	it('keeps a console path with its query', () => {
		expect(safeReturnPath('/de/admin/oauth/consent?client_id=https%3A%2F%2Fa.example%2Fc')).toBe(
			'/de/admin/oauth/consent?client_id=https%3A%2F%2Fa.example%2Fc'
		);
		expect(safeReturnPath('/en/admin')).toBe('/en/admin');
	});

	it.each([
		null,
		'',
		'https://evil.example/de/admin',
		'//evil.example/de/admin',
		'/\\evil.example',
		'/de/portal',
		'/de/administrator',
		'/auth/sso/login',
		'/de/admin/../../evil',
		'/de/admin#x',
		'javascript:alert(1)'
	])('refuses %s', (value) => {
		expect(safeReturnPath(value)).toBeNull();
	});
});
