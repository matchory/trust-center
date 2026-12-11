import { describe, expect, it } from 'vitest';
import { listOperations } from '../../src/lib/server/ops/index';

// A client labels a tool by its title and falls back to the name, so a title
// that is the name in other clothes ("Document categories create") is the
// failure this pins (operations spec §Transports).
describe('operation titles', () => {
	const operations = listOperations();

	it('registers operations to check', () => {
		expect(operations.length).toBeGreaterThan(0);
	});

	it('every title is unique', () => {
		const titles = operations.map((op) => op.title);
		expect(new Set(titles).size).toBe(titles.length);
	});

	it('every title starts with a capitalised verb, and is not a name in disguise', () => {
		for (const op of operations) {
			expect(op.title, op.name).toMatch(/^[A-Z][a-z]+ /);
			expect(op.title, op.name).not.toMatch(/[_.]/);
			expect(op.title, op.name).not.toBe(op.name);
		}
	});
});
