import { describe, expect, it } from 'vitest';
import { contrastRatio, relativeLuminance, WCAG_AA_TEXT } from '../../src/lib/contrast';

describe('WCAG contrast', () => {
	it('reads the two ends of the scale', () => {
		// The only two ratios in WCAG 2.1 that are exact, which is what makes
		// them the test: 21:1 for black on white, 1:1 for anything on itself.
		expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
		expect(contrastRatio('#4a5568', '#4a5568')).toBeCloseTo(1, 5);
	});

	it('does not care which colour is named first', () => {
		// The readout puts the operator's colour first and the surface second,
		// and an operator who picks a colour lighter than the surface must not
		// get a ratio below 1 — which is what an unordered division returns.
		expect(contrastRatio('#ffffff', '#767676')).toBeCloseTo(
			contrastRatio('#767676', '#ffffff'),
			10
		);
	});

	it('agrees with the published value for a known AA boundary pair', () => {
		// #767676 on white is the canonical "just passes AA text" grey — 4.54:1.
		// A value computed with the sRGB transfer function omitted comes out near
		// 3.5, so this case is what catches a linearisation mistake.
		expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
		expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
	});

	it('accepts a hex with or without its hash, in either case', () => {
		// The readout reads an `<input type="color">`, which always yields
		// lowercase `#rrggbb` — but the stored branding value is operator data
		// that has been through a Zod parse, and being strict about a leading
		// hash here would mean a second normalisation at the call site.
		expect(relativeLuminance('#FFFFFF')).toBeCloseTo(relativeLuminance('ffffff'), 10);
	});

	it('rejects malformed hex input by returning NaN', () => {
		// The function's contract states it returns NaN for malformed input.
		// This guards against a future caller checking Number.isNaN() to detect
		// bad input — that check must not lie. A five-digit string, a seven-digit
		// string, or an eight-digit hex-with-alpha are not valid six-digit hex
		// colours and should be rejected, not silently truncated or computed from
		// misaligned bytes.
		expect(Number.isNaN(relativeLuminance('abcde'))).toBe(true);
		expect(Number.isNaN(relativeLuminance('abcdefg'))).toBe(true);
		expect(Number.isNaN(relativeLuminance('aabbccdd'))).toBe(true);
		expect(Number.isNaN(relativeLuminance('gggggg'))).toBe(true);
	});

	it('propagates NaN from relativeLuminance through contrastRatio', () => {
		// contrastRatio calls relativeLuminance, so a malformed colour in either
		// position must produce NaN for the whole ratio.
		expect(Number.isNaN(contrastRatio('#abcde', '#ffffff'))).toBe(true);
		expect(Number.isNaN(contrastRatio('#ffffff', 'invalid'))).toBe(true);
	});

	it('rejects hex with mid-string hash as malformed', () => {
		// The hash must be optional and leading, not anywhere in the string. A
		// mid-string hash like 'ffff#ff' is not "six hex digits" — it is the
		// shape of a typo or corruption, and must not silently compute as a
		// valid colour.
		expect(Number.isNaN(relativeLuminance('ffff#ff'))).toBe(true);
		expect(Number.isNaN(relativeLuminance('ff#ffff'))).toBe(true);
	});
});
