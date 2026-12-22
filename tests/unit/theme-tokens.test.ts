import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { accentRamp, parseBranding } from '../../src/lib/server/content/branding';
import { actionRamp } from '../../src/lib/server/content/theme';

const css = readFileSync(fileURLToPath(new URL('../../src/app.css', import.meta.url)), 'utf8');

/**
 * Counts braces, since the media query wraps a block. Pass the trailing ` {`: `@custom-variant`
 * names the dark selector earlier in the file.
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
	return new Map([...found].map(([, name, value]) => [name!, value!.trim()]));
}

const aliases = declarations(block('@theme inline'));
const colourAliases = new Map([...aliases].filter(([name]) => name.startsWith('--color-')));
const root = declarations(block(':root {'));
const explicitDark = declarations(block("[data-theme='dark'] {"));
const systemDark = declarations(block(":root:not([data-theme='light']) {"));

describe('the token layer', () => {
	// A bare `@theme` inlines each value into the utility, so a dark selector would repaint nothing.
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

	// `--tc-*` is the operator's namespace: `brandingCss()` declares it on every portal page.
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

	// CSS cannot share a declaration list between these two, so neither may contain a literal.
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

describe.each([
	{ mode: 'light', ramp: 'light' },
	{ mode: 'dark', ramp: 'dark' }
])('the $mode accent ramp', ({ ramp }) => {
	const value = (name: string) => {
		const hex = root.get(`--ui-${ramp}-${name}`);
		if (!hex) throw new Error(`--ui-${ramp}-${name} is not declared in :root`);
		return hex;
	};

	it('reaches 4.5:1 against the panel and the canvas', () => {
		expect(contrast(value('accent'), value('panel'))).toBeGreaterThanOrEqual(4.5);
		expect(contrast(value('accent'), value('canvas'))).toBeGreaterThanOrEqual(4.5);
	});

	it('reaches 4.5:1 against its own surface', () => {
		expect(contrast(value('accent'), value('accent-surface'))).toBeGreaterThanOrEqual(4.5);
	});

	it('reaches 3:1 for the focus ring', () => {
		expect(contrast(value('accent'), value('panel'))).toBeGreaterThanOrEqual(3);
	});

	it('reaches 4.5:1 for text on a filled accent', () => {
		expect(contrast(value('accent-ink'), value('accent'))).toBeGreaterThanOrEqual(4.5);
	});

	it('reaches 4.5:1 for text on a filled action', () => {
		expect(contrast(value('action-ink'), value('action'))).toBeGreaterThanOrEqual(4.5);
		expect(contrast(value('action-ink'), value('action-hover'))).toBeGreaterThanOrEqual(4.5);
	});

	it('reaches 4.5:1 for the accent hover against the panel', () => {
		expect(contrast(value('accent-hover'), value('panel'))).toBeGreaterThanOrEqual(4.5);
	});
});

/** A failure here is a contrast bug: move the surface, never the threshold. */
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

	// Pinned as literals too: the equality above also holds for a derivation that greys the colour.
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
