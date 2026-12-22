import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('../../src/app.css', import.meta.url)), 'utf8');

const SCALE = {
	'--text-xs': { size: '0.75rem', weight: '500' },
	// 400: in Atkinson Hyperlegible 500 reads as bold, and whole tables are set in `sm`.
	'--text-sm': { size: '0.84375rem', weight: '400' },
	// No weight: the console wants 300 here and the portal does not, so it is set at the call sites.
	'--text-base': { size: '0.9375rem', weight: null },
	'--text-lg': { size: '1.0625rem', weight: '600' },
	'--text-2xl': { size: '1.75rem', weight: '600' }
};

describe('the type scale', () => {
	it.each(Object.entries(SCALE))('declares %s at its console value', (name, expected) => {
		expect(css).toMatch(new RegExp(`${name}:\\s*${expected.size};`));

		if (expected.weight === null) {
			expect(css).not.toMatch(new RegExp(`${name}--font-weight:`));
		} else {
			expect(css).toMatch(new RegExp(`${name}--font-weight:\\s*${expected.weight};`));
		}
	});

	// The portal's page title is `3xl` and must stay at Tailwind's 30px.
	it('leaves xl and 3xl alone', () => {
		expect(css).not.toMatch(/--text-xl:/);
		expect(css).not.toMatch(/--text-3xl:/);
	});
});

describe('the console face', () => {
	// Not `--ui-font-portal`: an operator's uploaded face overrides that one.
	it('sets the product face on the console shell, out of branding reach', () => {
		expect(css).toMatch(
			/--ui-font-console:\s*'Atkinson Hyperlegible Next Variable', ui-sans-serif, system-ui, sans-serif;/
		);
		expect(css).toMatch(/\.admin-shell\s*\{[^}]*font-family:\s*var\(--ui-font-console\);/);
	});
});

describe('the primitives', () => {
	it('use no arbitrary font size', () => {
		const root = fileURLToPath(new URL('../../src/lib/components', import.meta.url));
		const offenders = readdirSync(root, { recursive: true, encoding: 'utf8' })
			.filter((entry) => entry.endsWith('.svelte'))
			.filter((entry) => /text-\[\d+(\.\d+)?px\]/.test(readFileSync(`${root}/${entry}`, 'utf8')));

		expect(offenders).toEqual([]);
	});
});
