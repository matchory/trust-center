import { describe, expect, it } from 'vitest';
import { OpError } from '../../src/lib/server/ops/errors';
import { publishOnly } from '../../src/lib/server/ops/content/shared';

type Row = { slug: string; published: boolean; ids: string[] };
const opts = {
	published: (row: Row) => row.published,
	compare: ['slug', 'ids'] as const,
	field: 'published'
};
const current: Row = { slug: 'a', published: false, ids: ['x', 'y'] };

describe('publishOnly', () => {
	it('allows an edit that leaves the published flag alone, whatever else changes', () => {
		expect(publishOnly({ ...current, slug: 'b' }, current, opts)).toBe('allowed');
	});

	it('allows anything on a record that does not exist yet', () => {
		expect(publishOnly({ ...current, published: true }, null, opts)).toBe('allowed');
	});

	it('asks for confirmation when only the flag changes', () => {
		expect(publishOnly({ ...current, published: true }, current, opts)).toBe('confirm');
	});

	it('refuses a flag change that also changes another field', () => {
		expect(() => publishOnly({ ...current, published: true, slug: 'b' }, current, opts)).toThrow(
			OpError
		);
	});

	it('compares arrays as sets, so a reordered list is no change', () => {
		expect(publishOnly({ ...current, published: true, ids: ['y', 'x'] }, current, opts)).toBe(
			'confirm'
		);
		expect(() => publishOnly({ ...current, published: true, ids: ['x'] }, current, opts)).toThrow(
			OpError
		);
	});

	it('compares as sets, so a duplicate entry cannot stand in for a missing one', () => {
		expect(() =>
			publishOnly({ ...current, published: true, ids: ['x', 'x'] }, current, opts)
		).toThrow(OpError);
		expect(publishOnly({ ...current, published: true, ids: ['x', 'y', 'x'] }, current, opts)).toBe(
			'confirm'
		);
	});
});
