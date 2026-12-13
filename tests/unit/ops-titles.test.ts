import { describe, expect, it } from 'vitest';
import { listOperations } from '../../src/lib/server/ops/index';

// A client labels a tool by its title and falls back to the name, so a title
// that is the name in other clothes ("Document categories create") is the
// failure this pins (operations spec §Transports).
const VERBS = [
	'List',
	'Get',
	'Create',
	'Edit',
	'Update',
	'Set',
	'Delete',
	'Upload',
	'Publish',
	'Retire',
	'Search'
];
const LEADS_WITH_VERB = new RegExp(`^(${VERBS.join('|')}) `);

describe('operation titles', () => {
	const operations = listOperations();

	it('registers operations to check', () => {
		expect(operations.length).toBeGreaterThan(0);
	});

	it('every title is unique', () => {
		const titles = operations.map((op) => op.title);
		expect(new Set(titles).size).toBe(titles.length);
	});

	it('the verb rule refuses a name in other clothes', () => {
		expect('Document categories create').not.toMatch(LEADS_WITH_VERB);
		expect('Create document category').toMatch(LEADS_WITH_VERB);
	});

	it('every title starts with a verb from the allow-list, and is not a name in disguise', () => {
		for (const op of operations) {
			expect(op.title, op.name).toMatch(LEADS_WITH_VERB);
			expect(op.title, op.name).not.toMatch(/[_.]/);
			expect(op.title, op.name).not.toBe(op.name);
		}
	});
});
