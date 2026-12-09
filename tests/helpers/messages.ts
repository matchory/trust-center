import { readFileSync } from 'node:fs';

// Read as files rather than through Paraglide: a key missing from one catalog
// compiles to a silent fallback to the base locale, which is exactly the
// mixed-language page the catalog tests exist to rule out.
export function catalog(locale: string): Record<string, unknown> {
	const parsed = JSON.parse(readFileSync(`messages/${locale}.json`, 'utf8')) as Record<
		string,
		unknown
	>;
	delete parsed.$schema;

	return parsed;
}
