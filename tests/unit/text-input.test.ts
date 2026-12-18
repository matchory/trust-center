import { describe, expect, it } from 'vitest';
import { multiLineText, refusedForControl, singleLineText } from '../../src/lib/server/text-input';

describe('free text a visitor types', () => {
	it.each(['Nina\u0000Example', 'Eve\n+ Mallory', 'Eve\r\nMallory', 'Tab\there', 'Del\u007f'])(
		'refuses %j in a single-line field, naming control characters as the reason',
		(value) => {
			const parsed = singleLineText().trim().min(1).safeParse(value);
			expect(parsed.success).toBe(false);
			expect(refusedForControl(parsed.error!)).toBe(true);
		}
	);

	it('keeps line breaks and tabs in a multi-line field and refuses every other control', () => {
		expect(multiLineText().safeParse('First line\r\nsecond\tline').success).toBe(true);
		const parsed = multiLineText().safeParse('Purpose\u0000');
		expect(parsed.success).toBe(false);
		expect(refusedForControl(parsed.error!)).toBe(true);
	});

	it('accepts ordinary text, accents and punctuation included', () => {
		expect(
			singleLineText().safeParse('Zoë Müller-Lüdenscheidt, O’Brien & Co. (Ltd.)').success
		).toBe(true);
	});

	it('tells a missing value from a control character', () => {
		const parsed = singleLineText().trim().min(1).safeParse('   ');
		expect(refusedForControl(parsed.error!)).toBe(false);
	});
});
