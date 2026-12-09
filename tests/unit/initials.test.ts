import { describe, expect, it } from 'vitest';
import { initials } from '../../src/lib/admin/initials';

describe('initials', () => {
	it('takes the first and last word of a name', () => {
		expect(initials('Jean Moreau')).toBe('JM');
		expect(initials('Jean-Luc de la Tour')).toBe('JT');
	});

	it('splits an address on dots, underscores and hyphens, dropping a +tag', () => {
		expect(initials(null, 'j.moreau@acme.example')).toBe('JM');
		expect(initials(null, 'p_kowalski@x.example')).toBe('PK');
		expect(initials(null, 't-berg+trust@x.example')).toBe('TB');
	});

	it('uses the first two letters of a single word', () => {
		expect(initials('Simi')).toBe('SI');
		expect(initials(null, 'admin0@example.test')).toBe('AD');
	});

	it('uppercases the first character of each word, not its first byte', () => {
		expect(initials('ölçer ünal')).toBe('ÖÜ');
	});

	it('never returns an empty avatar', () => {
		expect(initials('', '')).toBe('?');
		expect(initials('   ')).toBe('?');
		expect(initials(undefined, null)).toBe('?');
	});

	it('prefers the name over the address', () => {
		expect(initials('Jean Moreau', 'x.y@acme.example')).toBe('JM');
	});
});
