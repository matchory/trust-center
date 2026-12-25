import { describe, expect, it } from 'vitest';
import { accentRamp, parseBranding } from '../../src/lib/server/content/branding';
import { brandingCss } from '../../src/lib/server/content/theme';

/** Implemented here, not imported: a sign error in `branding.ts` would cancel itself out. */
function relativeLuminance(hex: string): number {
	const channels = [1, 3, 5].map((offset) => {
		const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	});

	return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrast(a: string, b: string): number {
	const [low, high] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => x - y);
	return (high! + 0.05) / (low! + 0.05);
}

// The panel colours of src/app.css.
const LIGHT_PANEL = '#ffffff';
const DARK_PANEL = '#161a21';

const AA = 4.5;

const NAMED = ['#000000', '#ffffff', '#171717', '#0f62fe', '#f5c518', '#7f7f7f', '#2e5aac'];

const LEVELS = [0, 36, 73, 109, 146, 182, 219, 255];
const SWEEP = LEVELS.flatMap((r) =>
	LEVELS.flatMap((g) =>
		LEVELS.map((b) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`)
	)
);

function violations(primary: string): string[] {
	const { light, dark } = accentRamp(primary);

	const pairs: [string, string, string][] = [
		['light ink on accent', light.accentInk, light.accent],
		['dark ink on accent', dark.accentInk, dark.accent],
		['light accent on panel', light.accent, LIGHT_PANEL],
		['dark accent on panel', dark.accent, DARK_PANEL],
		['light accent on its surface', light.accent, light.accentSurface],
		['dark accent on its surface', dark.accent, dark.accentSurface]
	];

	return pairs
		.map(([label, a, b]) => [label, contrast(a, b)] as const)
		.filter(([, ratio]) => ratio < AA)
		.map(([label, ratio]) => `${primary} ${label}: ${ratio.toFixed(2)}:1`);
}

describe('the accent ramp derived from an operator colour', () => {
	it.each(NAMED)('%s clears AA on every pair the ramp is painted in', (primary) => {
		expect(violations(primary)).toEqual([]);
	});

	it('clears AA across 512 colours spanning the sRGB cube', () => {
		expect(SWEEP.flatMap(violations)).toEqual([]);
	});

	it.each(NAMED)('%s gives each hover a visible step from its accent', (primary) => {
		const { light, dark } = accentRamp(primary);

		for (const [label, base, hover] of [
			['light', light.accent, light.accentHover],
			['dark', dark.accent, dark.accentHover]
		]) {
			expect(hover, `${primary} ${label} hover equals its accent`).not.toBe(base);
			expect(
				Math.abs(relativeLuminance(hover!) - relativeLuminance(base!)),
				`${primary} ${label} hover is indistinguishable`
			).toBeGreaterThan(0.01);
		}
	});

	it('leaves a colour that is already in band untouched', () => {
		expect(accentRamp('#171717').light.accent).toBe('#171717');
		expect(accentRamp('#0f62fe').light.accent).not.toBe('#0f62fe');
	});

	it('darkens a bright colour without turning it grey', () => {
		const accent = accentRamp('#0f62fe').light.accent;
		const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(accent.slice(at, at + 2), 16));

		expect(b!).toBeGreaterThan(g!);
		expect(g!).toBeGreaterThan(r!);
	});

	// One colour from each part of the wheel: a hue lost for reds would pass a teal-only test.
	it.each(['#1c6b80', '#1e8ea5', '#c0392b', '#e89500', '#2e7d32', '#0f62fe', '#6a1b9a', '#d81b60'])(
		'%s gives a light surface that keeps its hue',
		(primary) => {
			const surface = accentRamp(primary).light.accentSurface;
			const channels = (hex: string) =>
				[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
			const strongest = (values: number[]) => values.indexOf(Math.max(...values));
			const tinted = channels(surface);

			expect(strongest(tinted), `${surface} leans another way`).toBe(strongest(channels(primary)));
			expect(
				Math.max(...tinted) - Math.min(...tinted),
				`${surface} is grey`
			).toBeGreaterThanOrEqual(10);
			expect(relativeLuminance(surface)).toBeGreaterThan(0.85);
		}
	);

	it.each(['#1c6b80', '#1e8ea5', '#c0392b', '#e89500', '#2e7d32', '#0f62fe', '#6a1b9a', '#d81b60'])(
		'%s gives a dark accent that keeps its hue',
		(primary) => {
			const { accent, accentHover } = accentRamp(primary).dark;
			const channels = (hex: string) =>
				[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
			const strongest = (values: number[]) => values.indexOf(Math.max(...values));
			const spread = (hex: string) => Math.max(...channels(hex)) - Math.min(...channels(hex));

			for (const hex of [accent, accentHover]) {
				expect(strongest(channels(hex)), `${hex} leans another way`).toBe(
					strongest(channels(primary))
				);
			}
			// Not the full spread: a lighter colour has less room in the gamut.
			expect(spread(accent), `${accent} is greyed`).toBeGreaterThanOrEqual(0.55 * spread(primary));
		}
	);

	it('is deterministic and case-insensitive', () => {
		expect(accentRamp('#0F62FE')).toEqual(accentRamp('#0f62fe'));
		expect(accentRamp('#0f62fe')).toEqual(accentRamp('#0f62fe'));
	});
});

describe('brandingCss', () => {
	const css = brandingCss(parseBranding({ primaryColor: '#0f62fe', surfaceColor: '#fafafa' }));

	it('keeps the operator namespace and adds the derived ramp', () => {
		expect(css).toContain('--tc-primary: #0f62fe');
		expect(css).toContain('--ui-light-accent: ');
		expect(css).toContain('--ui-dark-accent: ');
	});

	// app.css loads after this stylesheet, so on equal specificity it would win.
	it('doubles the selector so it outranks app.css whatever the load order', () => {
		expect(css).toContain(':root:root {');
	});

	// In dark mode app.css re-aliases the active token, which would drop an override of it.
	it('overrides the ramp layer and never the active token', () => {
		expect(css).not.toMatch(/--ui-accent(-[a-z]+)?\s*:/);
		expect(css).not.toMatch(/--ui-canvas\s*:/);
	});

	it('hands the light theme to the operator and keeps dark mode on the token layer', () => {
		expect(css).toContain('--ui-light-canvas: var(--tc-surface)');
		expect(css).toContain('--ui-light-ink: var(--tc-ink)');
		expect(css).not.toMatch(/--ui-dark-(canvas|ink)\s*:/);
	});
});
