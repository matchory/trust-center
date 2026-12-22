import { describe, expect, it } from 'vitest';
import { moveBefore } from '../../src/lib/admin/reorder';

const ids = ['a', 'b', 'c', 'd'];

describe('moveBefore', () => {
	it('moves an item before an earlier one', () => {
		expect(moveBefore(ids, 'd', 'b')).toEqual(['a', 'd', 'b', 'c']);
	});

	it('moves an item before a later one', () => {
		expect(moveBefore(ids, 'a', 'c')).toEqual(['b', 'a', 'c', 'd']);
	});

	it('moves an item to the end for null', () => {
		expect(moveBefore(ids, 'b', null)).toEqual(['a', 'c', 'd', 'b']);
	});

	it('does not mutate its input', () => {
		const input = [...ids];
		moveBefore(input, 'b', null);
		expect(input).toEqual(ids);
	});

	it('leaves the order unchanged for an item moved before itself', () => {
		expect(moveBefore(ids, 'c', 'c')).toEqual(ids);
	});
});
