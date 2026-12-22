import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { catalog } from '../helpers/messages';

/** Every source file's text, but for the message functions compiled from the catalogs. */
const sources = readdirSync('src', { recursive: true, encoding: 'utf8' })
	.filter((path) => /\.(ts|svelte)$/.test(path) && !path.startsWith(join('lib', 'paraglide')))
	.map((path) => ({ path, text: readFileSync(join('src', path), 'utf8') }));

describe('the message catalogs', () => {
	// What makes the check below exact: a key is only ever read as `m.key`. A key
	// built at run time would look unused, and its message would be deleted.
	it('are read by name only', () => {
		const dynamic = sources.filter(({ text }) =>
			/\bm\[|import \* as \w+ from .*paraglide/.test(text)
		);

		expect(dynamic.map(({ path }) => path)).toEqual([]);
	});

	it('hold no message nothing shows', () => {
		const used = new Set(
			sources.flatMap(({ text }) => [...text.matchAll(/\bm\.(\w+)/g)].map(([, key]) => key))
		);

		expect(Object.keys(catalog('en')).filter((key) => !used.has(key))).toEqual([]);
	});
});
