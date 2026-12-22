/** The contrast tests keep their own copy on purpose: a check must not use what it checks. */

export const WCAG_AA_TEXT = 4.5;

export const WCAG_AA_LARGE = 3;

export const MIN_SURFACE_LUMINANCE = 0.85;

export function isHexColour(value: string): boolean {
	return /^#[0-9a-fA-F]{6}$/.test(value);
}

export function relativeLuminance(hex: string): number {
	const digits = hex.replace(/^#/, '');
	if (!/^[0-9a-fA-F]{6}$/.test(digits)) return NaN;
	const channels = [0, 2, 4].map((offset) => {
		const srgb = Number.parseInt(digits.slice(offset, offset + 2), 16) / 255;
		return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
	});

	return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

export function contrastRatio(a: string, b: string): number {
	const [low, high] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => x - y);
	return (high! + 0.05) / (low! + 0.05);
}

/** Null rather than `NaN`, which compares false and would read as a fail. */
export function contrastReadout(
	foreground: string,
	background: string
): { ratio: number; passes: boolean } | null {
	const ratio = contrastRatio(foreground, background);
	if (!Number.isFinite(ratio)) return null;
	return { ratio, passes: ratio >= WCAG_AA_TEXT };
}
