import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('../../src/app.css', import.meta.url)), 'utf8');

/**
 * The console's scale. A10's was a step smaller throughout (10 / 12.5 / 13.5 /
 * 14.5px); the admin-visuals pass raised it because compliance staff read these
 * screens all day, and 10px labels were the first thing called unreadable.
 */
const SCALE = {
	'--text-xs': { size: '0.75rem', weight: '500' },
	// 400, not A10's 500: in Atkinson Hyperlegible 500 reads as bold, and `sm`
	// is the step whole tables are set in. Labels that want weight say
	// `font-medium` at the call site.
	'--text-sm': { size: '0.84375rem', weight: '400' },
	// `base` carries no weight of its own — see `app.css`. It is the one step
	// both surfaces use for different purposes (console descriptions want 300,
	// the portal's body copy does not), so the weight lives at the description
	// call sites.
	'--text-base': { size: '0.9375rem', weight: null },
	'--text-lg': { size: '1.0625rem', weight: '600' },
	'--text-2xl': { size: '1.75rem', weight: '600' }
};

describe('the type scale', () => {
	// Tailwind's own steps, retuned — not a parallel set of names. A call site
	// reads `text-sm`, and its size and weight are stated once (spec §2.3).
	it.each(Object.entries(SCALE))('declares %s at its console value', (name, expected) => {
		expect(css).toMatch(new RegExp(`${name}:\\s*${expected.size};`));

		if (expected.weight === null) {
			expect(css).not.toMatch(new RegExp(`${name}--font-weight:`));
		} else {
			expect(css).toMatch(new RegExp(`${name}--font-weight:\\s*${expected.weight};`));
		}
	});

	// `xl` and `3xl` keep Tailwind's defaults: the portal's page title is `3xl`
	// and must stay 30px, which is why the console's 28px title takes `2xl`
	// rather than growing `xl` (spec §2.3).
	it('leaves xl and 3xl alone', () => {
		expect(css).not.toMatch(/--text-xl:/);
		expect(css).not.toMatch(/--text-3xl:/);
	});
});

describe('the console face', () => {
	// Its own property, not `--ui-font-portal`: `brandingCss()` overrides that one
	// at `:root:root` when an operator uploads a face, and the console is a work
	// tool with one fixed face (admin-visuals spec).
	it('sets the product face on the console shell, out of branding reach', () => {
		expect(css).toMatch(
			/--ui-font-console:\s*'Atkinson Hyperlegible Next Variable', ui-sans-serif, system-ui, sans-serif;/
		);
		expect(css).toMatch(/\.admin-shell\s*\{[^}]*font-family:\s*var\(--ui-font-console\);/);
	});
});

describe('the primitives', () => {
	// Six arbitrary font sizes were the reason this scale exists. A seventh
	// would mean the scale is stated in two places again.
	it('use no arbitrary font size', () => {
		// `readdirSync(..., { recursive: true })` rather than a glob: `fs.globSync`
		// is too recent to rely on across the Node versions this repo builds under.
		const root = fileURLToPath(new URL('../../src/lib/components', import.meta.url));
		const offenders = readdirSync(root, { recursive: true, encoding: 'utf8' })
			.filter((entry) => entry.endsWith('.svelte'))
			.filter((entry) => /text-\[\d+(\.\d+)?px\]/.test(readFileSync(`${root}/${entry}`, 'utf8')));

		expect(offenders).toEqual([]);
	});
});
