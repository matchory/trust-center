import { describe, expect, it } from 'vitest';
import { slugField, slugFrom } from '../../src/lib/server/slug';

describe('slugFrom', () => {
	it.each([
		['Encrypted off-site database backups', 'encrypted-off-site-database-backups'],
		['Verschlüsselte externe Datenbanksicherungen', 'verschlusselte-externe-datenbanksicherungen'],
		['Größe & Maß', 'grosse-mass'],
		['ISO/IEC 27001:2022', 'iso-iec-27001-2022'],
		['  Is Matchory ISO 27001 certified?  ', 'is-matchory-iso-27001-certified'],
		['tl;dv', 'tl-dv'],
		['Café', 'cafe']
	])('%s → %s', (text, slug) => {
		expect(slugFrom(text)).toBe(slug);
	});

	it('is empty when nothing in the text can be part of an address', () => {
		expect(slugFrom('?!—')).toBe('');
	});

	it('cuts a long name at a hyphen, never inside a word', () => {
		const slug = slugFrom('word '.repeat(40));
		expect(slug.length).toBeLessThanOrEqual(80);
		expect(slug.endsWith('-')).toBe(false);
		expect(slug.split('-').every((part) => part === 'word')).toBe(true);
	});

	it('always produces what the slug field accepts', () => {
		for (const text of ['Ä Ö Ü', 'a--b', '-x-', 'ﬁle', 'Ⅻ chapter', 'İstanbul']) {
			const slug = slugFrom(text);
			if (slug) expect(slugField.safeParse(slug).success).toBe(true);
		}
	});
});
