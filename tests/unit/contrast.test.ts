import { describe, expect, it } from 'vitest';
import { contrastRatio, relativeLuminance, WCAG_AA_TEXT } from '../../src/lib/contrast';

describe('WCAG contrast', () => {
	it('reads the two ends of the scale', () => {
		expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
		expect(contrastRatio('#4a5568', '#4a5568')).toBeCloseTo(1, 5);
	});

	it('does not care which colour is named first', () => {
		expect(contrastRatio('#ffffff', '#767676')).toBeCloseTo(
			contrastRatio('#767676', '#ffffff'),
			10
		);
	});

	it('agrees with the published value for a known AA boundary pair', () => {
		// Without the sRGB transfer function this comes out near 3.5.
		expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
		expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
	});

	it('accepts a hex with or without its hash, in either case', () => {
		expect(relativeLuminance('#FFFFFF')).toBeCloseTo(relativeLuminance('ffffff'), 10);
	});

	it('rejects malformed hex input by returning NaN', () => {
		expect(Number.isNaN(relativeLuminance('abcde'))).toBe(true);
		expect(Number.isNaN(relativeLuminance('abcdefg'))).toBe(true);
		expect(Number.isNaN(relativeLuminance('aabbccdd'))).toBe(true);
		expect(Number.isNaN(relativeLuminance('gggggg'))).toBe(true);
	});

	it('propagates NaN from relativeLuminance through contrastRatio', () => {
		expect(Number.isNaN(contrastRatio('#abcde', '#ffffff'))).toBe(true);
		expect(Number.isNaN(contrastRatio('#ffffff', 'invalid'))).toBe(true);
	});

	it('rejects hex with mid-string hash as malformed', () => {
		expect(Number.isNaN(relativeLuminance('ffff#ff'))).toBe(true);
		expect(Number.isNaN(relativeLuminance('ff#ffff'))).toBe(true);
	});
});
