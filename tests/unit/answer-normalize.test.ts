import { describe, expect, it } from 'vitest';
import { normalizeQuestion } from '../../src/lib/answers/normalize';

describe('normalizeQuestion', () => {
	it('lowercases, collapses whitespace and drops trailing punctuation', () => {
		expect(normalizeQuestion('  Do you encrypt  DATA at rest?? ')).toBe(
			'do you encrypt data at rest'
		);
	});

	it('folds full-width characters', () => {
		expect(normalizeQuestion('ＤＯ you encrypt？')).toBe('do you encrypt');
	});

	it('strips every trailing mark and space but keeps inner punctuation', () => {
		expect(normalizeQuestion('Is it SOC 2: type II ?!.:; ')).toBe('is it soc 2: type ii');
	});
});
