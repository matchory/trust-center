import { readFileSync } from 'node:fs';

// Read as files: through Paraglide a missing key silently falls back to the base locale.
export function catalog(locale: string): Record<string, unknown> {
	const parsed = JSON.parse(readFileSync(`messages/${locale}.json`, 'utf8')) as Record<
		string,
		unknown
	>;
	delete parsed.$schema;

	return parsed;
}
