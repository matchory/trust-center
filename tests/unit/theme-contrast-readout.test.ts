import { describe, expect, it } from 'vitest';
import { contrastReadout, WCAG_AA_TEXT } from '../../src/lib/contrast';

/**
 * The branding page's "Primary colour on background" readout. It printed
 * "NaN:1" after every successful save: the form's reset emptied the bound hex
 * fields, the page's colour state followed them to '', and the ratio of an
 * empty string was formatted as a number. The page now follows the saved
 * value instead (see the e2e spec), and the readout refuses to compute a
 * ratio from anything that is not a colour — the same holds while an operator
 * is half-way through typing a hex.
 */
describe('the contrast readout', () => {
	it('has nothing to say about an empty colour', () => {
		expect(contrastReadout('', '#ffffff')).toBeNull();
		expect(contrastReadout('#1c6b80', '')).toBeNull();
	});

	it('has nothing to say about a hex that is still being typed', () => {
		expect(contrastReadout('#1c6b8', '#ffffff')).toBeNull();
		expect(contrastReadout('#1c6b80', '#fff')).toBeNull();
	});

	it('never reports a ratio that is not a number', () => {
		for (const [a, b] of [
			['', ''],
			['#', '#ffffff'],
			['#zzzzzz', '#ffffff'],
			['#000000', '#ffffff']
		] as const) {
			const readout = contrastReadout(a, b);
			if (readout) expect(Number.isFinite(readout.ratio)).toBe(true);
		}
	});

	it('gives the ratio and the verdict for two colours', () => {
		expect(contrastReadout('#111111', '#ffffff')).toMatchObject({ passes: true });
		const pale = contrastReadout('#ffee88', '#ffffff');
		expect(pale?.passes).toBe(false);
		expect(pale?.ratio).toBeLessThan(WCAG_AA_TEXT);
	});
});
