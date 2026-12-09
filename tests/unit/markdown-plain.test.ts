import { describe, expect, it } from 'vitest';
import { firstSentence } from '../../src/lib/markdown/plain';

describe('firstSentence', () => {
	it('takes the first sentence of the body', () => {
		expect(firstSentence('Takes effect next month. Customers were notified.', 'en')).toBe(
			'Takes effect next month.'
		);
	});

	it('reads Markdown as the words it renders, without its syntax or headings', () => {
		expect(firstSentence('## Heads up\n\nThe **new** _region_ is live. More soon.', 'en')).toBe(
			'The new region is live.'
		);
	});

	it('does not run one paragraph into the next', () => {
		expect(firstSentence('No full stop here\n\nSecond paragraph.', 'en')).toBe('No full stop here');
	});

	it('drops raw HTML instead of passing it on as text', () => {
		expect(firstSentence('<script>alert(1)</script>\n\nPlain words.', 'en')).toBe('Plain words.');
	});

	it('ends a sentence at a question mark too', () => {
		expect(firstSentence('Was ändert sich? Nichts für Sie.', 'de')).toBe('Was ändert sich?');
	});

	it('cuts a long sentence at a word boundary and marks the cut', () => {
		const long = `${'word '.repeat(40)}end.`;
		const result = firstSentence(long, 'en', 140);
		expect(result.length).toBeLessThanOrEqual(141);
		expect(result.endsWith('…')).toBe(true);
		expect(result.slice(0, -1)).toMatch(/word$/);
	});

	describe('cuts on what a reader sees as one character', () => {
		const graphemes = (text: string) => [
			...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)
		];
		const noLoneSurrogate = (text: string) =>
			Array.from(text).every((ch) => ch.codePointAt(0)! < 0xd800 || ch.codePointAt(0)! > 0xdfff);

		for (const [name, body] of [
			['an unbroken emoji run', `a${'😀'.repeat(200)}`],
			['an unbroken run of flags and families', '🇩🇪👨‍👩‍👧'.repeat(100)],
			['an unbroken CJK run', '数据保护'.repeat(60)]
		] as const) {
			it(`never splits a character in ${name}`, () => {
				const result = firstSentence(body, 'en', 140);
				expect(noLoneSurrogate(result)).toBe(true);
				expect(result.endsWith('…')).toBe(true);
				expect(graphemes(result).length).toBeLessThanOrEqual(141);
				// Every grapheme kept is one the body had, whole.
				const kept = graphemes(result.slice(0, -1)).map((part) => part.segment);
				const source = graphemes(body).map((part) => part.segment);
				expect(kept).toEqual(source.slice(0, kept.length));
			});
		}
	});

	// The home page's preview of an update whose body is only a heading: the
	// heading is skipped, so there is no sentence to show rather than a fragment.
	it('is empty for a body that is only a heading', () => {
		expect(firstSentence('## Scheduled maintenance', 'en')).toBe('');
	});

	it('is empty for an empty body', () => {
		expect(firstSentence('', 'en')).toBe('');
	});
});
