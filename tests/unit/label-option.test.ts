import { describe, expect, it } from 'vitest';
import { labelOption } from '../../src/lib/admin/labels';

describe('labelOption', () => {
	const a = { key: 'customer', name: 'Kunde' };
	const b = { key: 'customer-legacy', name: 'Kunde' };
	const c = { key: 'partner', name: 'Partner' };

	it('names a label by its name alone when no other has that name', () => {
		expect(labelOption(c, [a, b, c])).toBe('Partner');
	});

	it('adds the key when two labels share a name', () => {
		expect(labelOption(a, [a, b, c])).toBe('Kunde (customer)');
		expect(labelOption(b, [a, b, c])).toBe('Kunde (customer-legacy)');
	});
});
