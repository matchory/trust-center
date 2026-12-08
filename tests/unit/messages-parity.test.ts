import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Read as files rather than through Paraglide: a key missing from one catalog
// compiles to a silent fallback to the base locale, which is exactly the
// mixed-language page this test exists to rule out.
function catalog(locale: string): Record<string, unknown> {
	const parsed = JSON.parse(readFileSync(`messages/${locale}.json`, 'utf8')) as Record<
		string,
		unknown
	>;
	delete parsed.$schema;

	return parsed;
}

const en = catalog('en');
const de = catalog('de');

function placeholders(value: unknown): string[] {
	return [...new Set(JSON.stringify(value).match(/\{\w+\}/g) ?? [])].sort();
}

describe('the en and de catalogs', () => {
	it('have the same keys', () => {
		expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
	});

	it('use the same placeholders for every key', () => {
		const differing = Object.keys(en).filter(
			(key) => placeholders(en[key]).join() !== placeholders(de[key]).join()
		);

		expect(differing).toEqual([]);
	});

	it('declare both one and other for every German plural', () => {
		const incomplete = Object.entries(de)
			.filter(([, value]) => Array.isArray(value))
			.filter(([, value]) => {
				const cases = (value as { match?: Record<string, string> }[]).flatMap((variant) =>
					Object.keys(variant.match ?? {})
				);
				const plural = cases.some((c) => /=(one|other)$/.test(c));

				return (
					plural &&
					!(cases.some((c) => c.endsWith('=one')) && cases.some((c) => c.endsWith('=other')))
				);
			})
			.map(([key]) => key);

		expect(incomplete).toEqual([]);
	});
});
