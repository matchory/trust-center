/**
 * WCAG 2.1 relative luminance and contrast ratio, for a *component*.
 *
 * A7's readout updates as the operator drags a colour picker (spec §9.6), so
 * the maths has to run in the browser — and `#lib/server/content/branding.ts`,
 * which already has luminance arithmetic, may never be imported by a component.
 * That module also works in a different domain: linear-light sRGB triples,
 * because deriving the accent ramp needs closed-form luminance *scaling*. This
 * one answers a different question — the ratio between two hexes — and both are
 * worth having.
 *
 * The two unit tests that assert the token ramp's contrast deliberately do
 * **not** import this: a guarantee checked with the function that produced the
 * colours is not checked at all. Each says so in its own comment. Do not
 * "deduplicate" them into this file.
 *
 * Written out rather than taken from a package, for the reason
 * `theme-tokens.test.ts` gives: it is nine lines, and a colour-contrast
 * dependency in a security product's tree is a poor trade for nine lines.
 */

/** WCAG 2.1 AA, normal text. */
export const WCAG_AA_TEXT = 4.5;

/** WCAG 2.1 AA, large text — and 1.4.11's threshold for a UI component
 *  boundary, which is what the focus ring is measured against. */
export const WCAG_AA_LARGE = 3;

/**
 * Spec §4.3: the lightest an operator's surface may be darker than, since the
 * light theme paints white panels and the footer on it. Here rather than in
 * `theme.ts`, which refuses a save below it, so the settings page can tell
 * while the colour is being picked; both read this one value.
 */
export const MIN_SURFACE_LUMINANCE = 0.85;

/** What the stored branding accepts as a colour (`branding.ts`'s `hexColor`). */
export function isHexColour(value: string): boolean {
	return /^#[0-9a-fA-F]{6}$/.test(value);
}

/**
 * A six-digit hex, with or without its hash and in either case.
 *
 * Lenient on purpose: an `<input type="color">` always yields lowercase
 * `#rrggbb`, but the stored branding value is operator data, and being strict
 * here would only move a normalisation to the call site. A malformed value
 * yields `NaN`; `contrastReadout` is what keeps that from being shown.
 */
export function relativeLuminance(hex: string): number {
	const digits = hex.replace(/^#/, '');
	if (!/^[0-9a-fA-F]{6}$/.test(digits)) return NaN;
	const channels = [0, 2, 4].map((offset) => {
		const srgb = Number.parseInt(digits.slice(offset, offset + 2), 16) / 255;
		return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
	});

	return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

/**
 * The ratio between two colours, always ≥ 1.
 *
 * Ordered by luminance rather than by argument, because the caller does not
 * know which of an operator's colour and a surface is lighter — and an
 * unordered division returns a number below 1 for half the inputs, which reads
 * as a catastrophic failure rather than as an argument order.
 */
export function contrastRatio(a: string, b: string): number {
	const [low, high] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => x - y);
	return (high! + 0.05) / (low! + 0.05);
}

/**
 * The branding page's readout: the ratio and its verdict, or null while either
 * value is not a six-digit hex — half-typed in the hex field, or emptied by a
 * form reset. Null rather than `NaN`, which the page once printed as "NaN:1",
 * and which compares false against the threshold and so also read as a fail.
 */
export function contrastReadout(
	foreground: string,
	background: string
): { ratio: number; passes: boolean } | null {
	const ratio = contrastRatio(foreground, background);
	if (!Number.isFinite(ratio)) return null;
	return { ratio, passes: ratio >= WCAG_AA_TEXT };
}
