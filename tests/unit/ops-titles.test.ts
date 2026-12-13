import { describe, expect, it } from 'vitest';
import { listOperations } from '../../src/lib/server/ops/index';

// A client labels a tool by its title and falls back to the name, so a title
// that is the name in other clothes ("Document categories create") is the
// failure this pins (operations spec §Transports). It is checked as that, and
// not through an allow-list of leading verbs: the list made new operations take
// the nearest listed verb ("Create answer outcome" for recording one) or grow
// by hand.
const TITLE_MAX = 40;

// A capitalised first word and at least one more; no trailing period.
const SHAPE = /^[A-Z][a-z-]* \S.*[^.]$/;

function isNameInOtherClothes(title: string, name: string): boolean {
	return title.toLowerCase() === name.replace(/[_.]/g, ' ');
}

describe('operation titles', () => {
	const operations = listOperations();

	it('registers operations to check', () => {
		expect(operations.length).toBeGreaterThan(0);
	});

	it('every title is unique', () => {
		const titles = operations.map((op) => op.title);
		expect(new Set(titles).size).toBe(titles.length);
	});

	it('the rules refuse a name in other clothes and accept a sentence', () => {
		expect(isNameInOtherClothes('Document categories create', 'document_categories.create')).toBe(
			true
		);
		expect(isNameInOtherClothes('Create document category', 'document_categories.create')).toBe(
			false
		);
		expect('Create document category.').not.toMatch(SHAPE);
		expect('create document category').not.toMatch(SHAPE);
		expect('Record answer outcome').toMatch(SHAPE);
	});

	it('every title is a short sentence-case phrase, and not a name in disguise', () => {
		for (const op of operations) {
			expect(op.title, op.name).toMatch(SHAPE);
			expect(op.title.length, op.name).toBeLessThanOrEqual(TITLE_MAX);
			expect(op.title, op.name).not.toMatch(/[_.]/);
			expect(isNameInOtherClothes(op.title, op.name), op.name).toBe(false);
		}
	});
});
