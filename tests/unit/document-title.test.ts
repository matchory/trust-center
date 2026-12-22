import { describe, expect, it } from 'vitest';
import { documentTitle } from '../../src/lib/document-title';

describe('documentTitle', () => {
	it('joins the parts, most specific first, with an en dash', () => {
		expect(documentTitle('Einladen', 'Freigaben', 'Nordwind')).toBe(
			'Einladen – Freigaben – Nordwind'
		);
	});

	it('leaves out a missing or blank part instead of a dangling separator', () => {
		expect(documentTitle(undefined, 'Freigaben', null, ' ', 'Nordwind')).toBe(
			'Freigaben – Nordwind'
		);
		expect(documentTitle('Nordwind')).toBe('Nordwind');
	});

	it('never uses a middle dot', () => {
		expect(documentTitle('a', 'b')).not.toContain('\u00b7');
	});
});
