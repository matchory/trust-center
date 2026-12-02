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

	it('is empty for an empty body', () => {
		expect(firstSentence('', 'en')).toBe('');
	});
});
