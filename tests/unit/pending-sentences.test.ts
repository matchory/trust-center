import { describe, expect, it } from 'vitest';
import { sentences } from '../../src/lib/server/ops/sentences';
import { catalog } from '../helpers/messages';

describe('a pending action in every language', () => {
	it('keeps the English as written and gives each name the quotation marks of its language', () => {
		expect(sentences((locale) => `${locale}: “A” zu „B“, “C”`)).toEqual({
			description: 'en: “A” zu „B“, “C”',
			descriptions: { de: 'de: „A“ zu „B“, „C“' }
		});
	});

	// A sentence names what is confirmed, so a language that drops one of its
	// values asks the person to confirm less than the call does.
	it('says every value in German that the English says', () => {
		const inputs = (text: unknown) => [...new Set(String(text).match(/\{\w+\}/g) ?? [])].sort();
		const de = catalog('de');
		const pending = Object.entries(catalog('en')).filter(([key]) => key.startsWith('pending_'));
		expect(pending.length).toBeGreaterThan(80);
		for (const [key, text] of pending) expect(inputs(de[key]), key).toEqual(inputs(text));
	});
});
