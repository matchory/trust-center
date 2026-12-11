import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { accentRamp, parseBranding } from '../../src/lib/server/content/branding';
import { actionRamp } from '../../src/lib/server/content/theme';

const css = readFileSync(fileURLToPath(new URL('../../src/app.css', import.meta.url)), 'utf8');

/**
 * The body of the block whose header text appears first, brace-counted rather
 * than matched to the next `}` — the media query wraps a second block, and a
 * non-counting match would truncate at the inner one.
 *
 * Callers pass the trailing ` {`, and must. `@custom-variant` names
 * `[data-theme='dark']` twice before the real selector appears, so a header of
 * just `[data-theme='dark']` matches that line and the search for `{` runs on
 * to `@theme inline {` — returning the alias block, which then passes the
 * dark-selector assertion by being compared against itself.
 */
function block(header: string): string {
	const start = css.indexOf(header);
	if (start === -1) throw new Error(`no block found for ${header}`);

	const open = css.indexOf('{', start);
	let depth = 0;

	for (let i = open; i < css.length; i++) {
		if (css[i] === '{') depth++;
		else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
	}

	throw new Error(`unterminated block for ${header}`);
}

function declarations(body: string): Map<string, string> {
	const found = body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;}]+);/g);
	// noUncheckedIndexedAccess types every capture group as possibly undefined;
	// the regex guarantees both groups whenever a match exists at all.
	return new Map([...found].map(([, name, value]) => [name!, value!.trim()]));
}

const aliases = declarations(block('@theme inline'));
// The block gained the type scale in phase 1 (spec §2.3). The colour
// assertions below are about the colour mechanism, so they read the colour
// half; `type-scale.test.ts` owns the rest. Partitioning here rather than
// loosening the count keeps "twenty-one, and every one an indirection" exact.
const colourAliases = new Map([...aliases].filter(([name]) => name.startsWith('--color-')));
const root = declarations(block(':root {'));
const explicitDark = declarations(block("[data-theme='dark'] {"));
const systemDark = declarations(block(":root:not([data-theme='light']) {"));

describe('the token layer', () => {
	// A bare `@theme` inlines each value into the generated utility, so
	// `bg-canvas` becomes a literal hex and redefining the property under a dark
	// selector repaints nothing. This is the whole mechanism (spec §2.1).
	it('uses @theme inline and never a bare @theme', () => {
		expect(css).toContain('@theme inline');
		expect(css).not.toMatch(/@theme\s+\{/);
	});

	it('declares twenty-one colour aliases, each pointing at a --ui- property', () => {
		expect(colourAliases.size).toBe(21);

		for (const [name, value] of colourAliases) {
			expect(name).toMatch(/^--color-/);
			expect(value).toMatch(/^var\(--ui-[a-z-]+\)$/);
		}
	});

	// `--tc-*` is the operator's namespace: brandingCss() declares --tc-primary,
	// --tc-surface and --tc-ink at :root, and app.css loads next to
	// /branding.css on every portal page (spec §2.1).
	it('never claims a name in the branding namespace', () => {
		expect(css).not.toMatch(/--tc-/);
	});

	it('gives every alias target a light ramp, a dark ramp and a light default', () => {
		for (const value of colourAliases.values()) {
			const token = value.slice('var('.length, -1);
			const bare = token.replace('--ui-', '');

			expect(root.has(`--ui-light-${bare}`), `${token} has no light ramp`).toBe(true);
			expect(root.has(`--ui-dark-${bare}`), `${token} has no dark ramp`).toBe(true);
			expect(root.get(token)).toBe(`var(--ui-light-${bare})`);
		}
	});

	// The two dark selectors cannot be one block — CSS has no way to share a
	// declaration list across a bare selector and one inside a media query. What
	// keeps them from drifting is that neither contains a literal: both are
	// nothing but aliases onto the single ramp declared in :root.
	it.each([
		['the explicit dark selector', explicitDark],
		['the prefers-color-scheme selector', systemDark]
	])('%s aliases every token and states no colour of its own', (_label, dark) => {
		const targets = [...colourAliases.values()].map((value) => value.slice('var('.length, -1));

		expect([...dark.keys()].sort()).toEqual([...targets].sort());

		for (const [name, value] of dark) {
			expect(value).toBe(`var(--ui-dark-${name.replace('--ui-', '')})`);
		}
	});

	it('states every literal colour exactly once, in :root', () => {
		for (const [name, value] of root) {
			const isRamp = name.startsWith('--ui-light-') || name.startsWith('--ui-dark-');
			expect(/#[0-9a-f]{3,8}/i.test(value), `${name} is a literal outside a ramp`).toBe(isRamp);
		}
	});
});

/**
 * WCAG 2.1 relative luminance. Written out rather than taken from a package
 * because it is nine lines and because a colour-contrast dependency in a
 * security product's tree is a poor trade for nine lines.
 */
function luminance(hex: string): number {
	const int = Number.parseInt(hex.replace('#', ''), 16);
	const channels = [(int >> 16) & 255, (int >> 8) & 255, int & 255];

	const linear = channels.map((value) => {
		const srgb = value / 255;
		return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
	});

	return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

function contrast(a: string, b: string): number {
	const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (light! + 0.05) / (dark! + 0.05);
}

/**
 * The mockups are all light (spec §2.2), so the dark ramp has no drawn
 * reference and these assertions are the only thing between it and a
 * plausible-looking failure. The accent hex is pinned by the mockups: when one
 * of these fails, the surface or the hover moves, never the accent.
 */
describe.each([
	{ mode: 'light', ramp: 'light' },
	{ mode: 'dark', ramp: 'dark' }
])('the $mode accent ramp', ({ ramp }) => {
	const value = (name: string) => {
		const hex = root.get(`--ui-${ramp}-${name}`);
		if (!hex) throw new Error(`--ui-${ramp}-${name} is not declared in :root`);
		return hex;
	};

	// 1.4.3: body text and the underlined links the console draws in accent.
	it('reaches 4.5:1 against the panel and the canvas', () => {
		expect(contrast(value('accent'), value('panel'))).toBeGreaterThanOrEqual(4.5);
		expect(contrast(value('accent'), value('canvas'))).toBeGreaterThanOrEqual(4.5);
	});

	// The active nav item and every `info` badge are accent-on-accent-surface.
	// This is the tightest pair in the palette, which is why it is asserted
	// rather than eyeballed.
	it('reaches 4.5:1 against its own surface', () => {
		expect(contrast(value('accent'), value('accent-surface'))).toBeGreaterThanOrEqual(4.5);
	});

	// 1.4.11: the focus ring is `outline: 2px solid var(--ui-accent)` on a
	// panel. A console that grants document access must be keyboard-operable
	// visibly.
	it('reaches 3:1 for the focus ring', () => {
		expect(contrast(value('accent'), value('panel'))).toBeGreaterThanOrEqual(3);
	});

	// A filled primary button is accent-ink on accent.
	it('reaches 4.5:1 for text on a filled accent', () => {
		expect(contrast(value('accent-ink'), value('accent'))).toBeGreaterThanOrEqual(4.5);
	});

	// The action button is action-ink on action; it is the one main button per
	// portal screen, so its label must clear the same bar as the accent's.
	it('reaches 4.5:1 for text on a filled action', () => {
		expect(contrast(value('action-ink'), value('action'))).toBeGreaterThanOrEqual(4.5);
		expect(contrast(value('action-ink'), value('action-hover'))).toBeGreaterThanOrEqual(4.5);
	});

	// A link's hover state is body text too, and it is the only accent value the
	// assertions above never reach.
	it('reaches 4.5:1 for the accent hover against the panel', () => {
		expect(contrast(value('accent-hover'), value('panel'))).toBeGreaterThanOrEqual(4.5);
	});
});

/**
 * The other three tones, on their own surfaces. Every `Badge` and every `Notice`
 * draws `ok`/`warn`/`danger` ink on the matching `-surface`, and light `warn`
 * measures 4.85 — inside the same margin the accent assertions exist to protect,
 * and previously unguarded in both ramps.
 *
 * When one of these fails it is a contrast bug, not a test to be tuned: move the
 * surface, never the threshold.
 */
describe.each([
	{ mode: 'light', ramp: 'light' },
	{ mode: 'dark', ramp: 'dark' }
])('the $mode status tones', ({ ramp }) => {
	const value = (name: string) => {
		const hex = root.get(`--ui-${ramp}-${name}`);
		if (!hex) throw new Error(`--ui-${ramp}-${name} is not declared in :root`);
		return hex;
	};

	it.each(['ok', 'warn', 'danger'])('reaches 4.5:1 for %s on its own surface', (tone) => {
		expect(contrast(value(tone), value(`${tone}-surface`))).toBeGreaterThanOrEqual(4.5);
	});
});

/**
 * An unthemed console and portal must agree with a themed one that saved the
 * default colour, so the literals in app.css are pinned to the derivation
 * rather than trusted to have been copied by hand.
 */
describe('the default ramps in app.css', () => {
	it('equal what accentRamp derives from the default primary colour', () => {
		const { light, dark } = accentRamp(parseBranding({}).primaryColor);

		for (const [mode, ramp] of [
			['light', light],
			['dark', dark]
		] as const) {
			expect(root.get(`--ui-${mode}-accent`)).toBe(ramp.accent);
			expect(root.get(`--ui-${mode}-accent-hover`)).toBe(ramp.accentHover);
			expect(root.get(`--ui-${mode}-accent-ink`)).toBe(ramp.accentInk);
			expect(root.get(`--ui-${mode}-accent-surface`)).toBe(ramp.accentSurface);
		}
	});

	// The equality above holds for any derivation, a greying one included, so the
	// dark values are also pinned as literals. Lifted by blending toward white the
	// default teal was `#7f99a5`, a blue-grey; lifted on a grey with its offset
	// scaled (`withLuminance`) it keeps the brand's hue at the same luminance.
	it('lift the default teal into the dark band without greying it', () => {
		expect(root.get('--ui-dark-accent')).toBe('#2fa1c0');
		expect(root.get('--ui-dark-accent-hover')).toBe('#37badc');
		expect(root.get('--ui-dark-accent-surface')).toBe('#08303b');
		expect(root.get('--ui-dark-action')).toBe('#2fa1c0');
		expect(root.get('--ui-dark-action-hover')).toBe('#37badc');
	});

	it('give the action the values actionRamp derives with no action colour set', () => {
		const ramp = actionRamp(parseBranding({}))!;

		for (const mode of ['light', 'dark'] as const) {
			expect(root.get(`--ui-${mode}-action`)).toBe(ramp[mode].action);
			expect(root.get(`--ui-${mode}-action-hover`)).toBe(ramp[mode].actionHover);
			expect(root.get(`--ui-${mode}-action-ink`)).toBe(ramp[mode].actionInk);
		}
	});
});
