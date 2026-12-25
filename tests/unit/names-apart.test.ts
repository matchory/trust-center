import { expect, it } from 'vitest';
import { namesApart } from '../../src/lib/admin/names';

const row = (id: string, names: Record<string, string>) => ({ id, slug: `slug-${id}`, names });

it('names that read the same carry their slug, others do not', () => {
	expect(
		namesApart(
			[
				row('a', { de: 'Kunden' }),
				row('b', { de: ' KUNDEN\u200b' }),
				row('c', { de: 'Ku\u202enden' }),
				row('d', { de: 'Partner' }),
				row('e', {})
			],
			'de',
			'de'
		)
	).toEqual({
		a: 'Kunden [slug-a]',
		b: ' KUNDEN\u200b [slug-b]',
		c: 'Ku\u202enden [slug-c]',
		d: 'Partner',
		e: 'slug-e'
	});
});

it('compares what is shown in the language, its fallback included', () => {
	const rows = [row('a', { de: 'Kunden', en: 'Customers' }), row('b', { de: 'Kunden' })];
	expect(namesApart(rows, 'en', 'de')).toEqual({ a: 'Customers', b: 'Kunden' });
	expect(namesApart(rows, 'de', 'de')).toEqual({
		a: 'Kunden [slug-a]',
		b: 'Kunden [slug-b]'
	});
});
