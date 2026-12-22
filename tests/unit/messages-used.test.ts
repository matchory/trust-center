import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { catalog } from '../helpers/messages';

/** Without comments: a message only a comment names is not shown. */
const code = (text: string) =>
	text
		.replace(/<!--[\s\S]*?-->/g, ' ')
		.replace(/(^|[\s({])\/\*[\s\S]*?\*\//g, '$1')
		.replace(/(^|\s)\/\/.*$/gm, '$1');

const sources = readdirSync('src', { recursive: true, encoding: 'utf8' })
	.filter((path) => /\.(ts|svelte)$/.test(path) && !path.startsWith(join('lib', 'paraglide')))
	.map((path) => ({ path, text: code(readFileSync(join('src', path), 'utf8')) }));

describe('the message catalogs', () => {
	// A key built at run time would look unused below, and its message would be deleted.
	it('are read by name only', () => {
		const dynamic = sources.filter(({ text }) =>
			/\bm\[|import \* as \w+ from .*paraglide/.test(text)
		);

		expect(dynamic.map(({ path }) => path)).toEqual([]);
	});

	it('are not kept by a comment that names a message', () => {
		const text = `a(m.shown()); // m.line()\n/** m.block() */ <!-- m.markup() --> 'https://x/' + m.kept()`;
		expect(code(text).match(/m\.\w+/g)).toEqual(['m.shown', 'm.kept']);
	});

	it('hold no message nothing shows', () => {
		const used = new Set(
			sources.flatMap(({ text }) => [...text.matchAll(/\bm\.(\w+)/g)].map(([, key]) => key))
		);

		expect(Object.keys(catalog('en')).filter((key) => !used.has(key))).toEqual([]);
	});
});
