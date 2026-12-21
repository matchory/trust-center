import { describe, expect, it } from 'vitest';
import { moveBefore, moveBy } from '../../src/lib/admin/reorder';

const ids = ['a', 'b', 'c', 'd'];

describe('moveBy', () => {
	it('swaps a middle item with its neighbour', () => {
		expect(moveBy(ids, 'b', 1)).toEqual(['a', 'c', 'b', 'd']);
		expect(moveBy(ids, 'c', -1)).toEqual(['a', 'c', 'b', 'd']);
	});

	it('leaves the first item in place when moved up', () => {
		expect(moveBy(ids, 'a', -1)).toEqual(ids);
	});

	it('leaves the last item in place when moved down', () => {
		expect(moveBy(ids, 'd', 1)).toEqual(ids);
	});

	it('does not mutate its input', () => {
		const input = [...ids];
		moveBy(input, 'b', 1);
		expect(input).toEqual(ids);
	});
});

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

	it('leaves the order unchanged for an item moved before itself', () => {
		expect(moveBefore(ids, 'c', 'c')).toEqual(ids);
	});
});
