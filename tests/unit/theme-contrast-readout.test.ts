import { describe, expect, it } from 'vitest';
import { contrastReadout, WCAG_AA_TEXT } from '../../src/lib/contrast';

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
