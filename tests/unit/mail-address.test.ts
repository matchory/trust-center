import { describe, expect, it } from 'vitest';
import { replyToAddress } from '../../src/lib/server/mail/address';

describe('replyToAddress', () => {
	it('admits one well-formed address, trimmed', () => {
		expect(replyToAddress('asker@matchory.example')).toBe('asker@matchory.example');
		expect(replyToAddress('  asker@matchory.example ')).toBe('asker@matchory.example');
	});

	it.each([
		['a list', 'asker@matchory.example, other@evil.example'],
		['a semicolon list', 'asker@matchory.example;other@evil.example'],
		['a display name', 'Asker <asker@matchory.example>'],
		['angle brackets', '<asker@matchory.example>'],
		['inner whitespace', 'asker @matchory.example'],
		['a header break', 'asker@matchory.example\r\nBcc: other@evil.example'],
		['a bare line feed', 'asker@matchory.example\nother@evil.example'],
		['no address', 'not-an-address'],
		['too long', `${'a'.repeat(250)}@matchory.example`]
	])('refuses %s', (_, value) => {
		expect(replyToAddress(value)).toBeNull();
	});

	it('answers nothing for nothing', () => {
		expect(replyToAddress('')).toBeNull();
		expect(replyToAddress(null)).toBeNull();
		expect(replyToAddress(undefined)).toBeNull();
	});
});
